import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  ALLOWED_MIME,
  DriveSessionSchema,
  FileSignSchema,
  MAX_FILE_BYTES,
  StoragePutSchema,
  uuidv7,
  type StorageInfo,
} from '@duely/shared';
import { CurrentUser, ZodPipe, type AuthedUser } from '../common/http';
import { decrypt, encrypt, sha1 } from '../common/crypto';
import { config } from '../config';
import {
  FileAttachmentModel,
  IntegrationAccountModel,
  StorageConfigModel,
  UserModel,
  LOCAL_SUB_PREFIX,
} from '../db/models';
import { GoogleSyncService } from '../google/google-sync.service';
import { DriveNotes } from '../drive/drive-notes';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const MIME_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
};

interface CloudinaryCreds {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  folder: string;
}

/** Cloudinary request signature: sha1 of sorted k=v pairs + secret. */
export function cloudinarySignature(
  params: Record<string, string | number>,
  secret: string,
): string {
  const s = Object.keys(params)
    .filter((k) => params[k] !== '' && params[k] != null)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return sha1(s + secret);
}

/**
 * Download URLs for a Cloudinary asset.
 * - Documents (raw): the signed, expiring API download endpoint. Unlike CDN delivery it works even when
 *   the account blocks public PDF/ZIP delivery (the default for new accounts), and needs no URL-encoding
 *   tricks for folders with spaces.
 * - Images: the stored secure_url (exact version + encoding), else a properly encoded CDN URL.
 * `fallbackUrl` lets the app try the other route if the first answers 4xx.
 */
export function cloudinaryDownload(
  c: { cloudName: string; apiKey: string; apiSecret: string },
  publicId: string,
  mime: string,
  remoteUrl: string | null,
  now = Date.now(),
): { url: string; headers: Record<string, string>; fallbackUrl: string | null } {
  const type = mime.startsWith('image/') ? 'image' : 'raw';
  const encodedPath = publicId.split('/').map(encodeURIComponent).join('/');
  const cdn =
    remoteUrl ?? `https://res.cloudinary.com/${c.cloudName}/${type}/upload/${encodedPath}`;
  if (type === 'image') return { url: cdn, headers: {}, fallbackUrl: null };
  const timestamp = Math.floor(now / 1000);
  const params = { public_id: publicId, type: 'upload', timestamp, expires_at: timestamp + 3600 };
  const signature = cloudinarySignature(params, c.apiSecret);
  const qs = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    api_key: c.apiKey,
    signature,
  });
  return {
    url: `https://api.cloudinary.com/v1_1/${c.cloudName}/raw/download?${qs.toString()}`,
    headers: {},
    fallbackUrl: cdn,
  };
}

export function validateFile(mime: string, size: number): void {
  if (!(ALLOWED_MIME as readonly string[]).includes(mime))
    throw new BadRequestException(`File type not allowed: ${mime}`);
  if (size > MAX_FILE_BYTES) throw new BadRequestException('File is larger than 25 MB');
}

async function isOwnerUser(userId: string): Promise<boolean> {
  const owner = config().ownerEmail;
  if (!owner) return false;
  const u = await UserModel.findById(userId).lean();
  // The owner's Cloudinary goes to the Google-verified owner account only.
  return !!u && !u.googleSub.startsWith(LOCAL_SUB_PREFIX) && u.email.toLowerCase() === owner;
}

/** The user's Cloudinary credentials (their own, or the owner's account for the owner). Server-side only. */
export async function cloudinaryCredsFor(userId: string): Promise<CloudinaryCreds | null> {
  const sc = await StorageConfigModel.findOne({ userId }).lean();
  const owner = config().ownerCloudinary;
  if (sc?.provider === 'cloudinary' && sc.cloudinary && !sc.useOwner) {
    return {
      cloudName: sc.cloudinary.cloudName,
      apiKey: sc.cloudinary.apiKey,
      apiSecret: decrypt(sc.cloudinary.apiSecretEnc),
      folder: sc.cloudinary.folder || 'duely',
    };
  }
  if ((sc?.useOwner || !sc) && owner && (await isOwnerUser(userId)))
    return { ...owner, folder: 'duely' };
  return null;
}

@Controller()
export class StorageController {
  constructor(private readonly google: GoogleSyncService) {}

  private isOwner(userId: string): Promise<boolean> {
    return isOwnerUser(userId);
  }

  private creds(userId: string): Promise<CloudinaryCreds | null> {
    return cloudinaryCredsFor(userId);
  }

  @Get('storage')
  async get(@CurrentUser() u: AuthedUser): Promise<StorageInfo> {
    const sc = await StorageConfigModel.findOne({ userId: u.userId }).lean();
    const acc = await IntegrationAccountModel.findOne({ userId: u.userId }).lean();
    const owner = await this.isOwner(u.userId);
    const usingOwner =
      (!sc || !!sc.useOwner) && owner && !!config().ownerCloudinary && sc?.provider !== 'gdrive';
    return {
      provider: sc?.provider ?? (usingOwner ? 'cloudinary' : null),
      usingOwnerCloudinary: usingOwner,
      cloudName: usingOwner
        ? config().ownerCloudinary!.cloudName
        : (sc?.cloudinary?.cloudName ?? undefined),
      pdfDeliveryConfirmed: usingOwner ? true : !!sc?.pdfDeliveryConfirmed,
      hasDriveScope: !!acc?.scopes.includes(DRIVE_SCOPE),
    };
  }

  /** PUT /storage — validates Cloudinary creds with a signed ping before saving (§12). */
  @Put('storage')
  async put(
    @CurrentUser() u: AuthedUser,
    @Body(new ZodPipe(StoragePutSchema)) b: z.infer<typeof StoragePutSchema>,
  ) {
    const existing = await StorageConfigModel.findOne({ userId: u.userId }).lean();
    const id = existing?._id ?? uuidv7();
    if (b.provider === 'gdrive') {
      const acc = await IntegrationAccountModel.findOne({ userId: u.userId }).lean();
      if (!acc?.scopes.includes(DRIVE_SCOPE))
        throw new BadRequestException('Grant Google Drive access first');
      await StorageConfigModel.updateOne(
        { userId: u.userId },
        {
          $set: {
            _id: id,
            provider: 'gdrive',
            useOwner: false,
            cloudinary: null,
            pdfDeliveryConfirmed: true,
          },
        },
        { upsert: true },
      );
      return this.get(u);
    }
    if (b.useOwner) {
      if (!(await this.isOwner(u.userId)) || !config().ownerCloudinary)
        throw new ForbiddenException();
      await StorageConfigModel.updateOne(
        { userId: u.userId },
        {
          $set: {
            _id: id,
            provider: 'cloudinary',
            useOwner: true,
            cloudinary: null,
            pdfDeliveryConfirmed: true,
          },
        },
        { upsert: true },
      );
      return this.get(u);
    }
    if (!b.cloudinary) throw new BadRequestException('Cloudinary credentials required');
    const { cloudName, apiKey, apiSecret, folder } = b.cloudinary;
    const ping = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/ping`,
      {
        headers: {
          Authorization: `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')}`,
        },
      },
    ).catch(() => null);
    if (!ping || !ping.ok) throw new BadRequestException('Cloudinary rejected these credentials');
    await StorageConfigModel.updateOne(
      { userId: u.userId },
      {
        $set: {
          _id: id,
          provider: 'cloudinary',
          useOwner: false,
          cloudinary: {
            cloudName,
            apiKey,
            apiSecretEnc: encrypt(apiSecret),
            folder: folder || 'duely',
          },
          pdfDeliveryConfirmed: b.pdfDeliveryConfirmed,
        },
      },
      { upsert: true },
    );
    return this.get(u);
  }

  /** §9.2 Cloudinary: sign a direct upload; the secret never leaves the server. */
  @Post('files/sign')
  @HttpCode(200)
  async sign(
    @CurrentUser() u: AuthedUser,
    @Body(new ZodPipe(FileSignSchema)) b: z.infer<typeof FileSignSchema>,
  ) {
    validateFile(b.mime, b.size);
    const c = await this.creds(u.userId);
    if (!c) throw new BadRequestException('Cloudinary is not configured');
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = [c.folder, ...(b.folder ? b.folder.split('/') : [])]
      .map((p) => p.replace(/[^\w\- ]+/g, '').trim())
      .filter(Boolean)
      .join('/');
    const publicId =
      b.resourceType === 'raw' ? `${b.attachmentId}${MIME_EXT[b.mime] ?? ''}` : b.attachmentId;
    const params = { folder, public_id: publicId, timestamp };
    return {
      uploadUrl: `https://api.cloudinary.com/v1_1/${c.cloudName}/${b.resourceType}/upload`,
      cloudName: c.cloudName,
      apiKey: c.apiKey,
      timestamp,
      folder,
      publicId,
      resourceType: b.resourceType,
      signature: cloudinarySignature(params, c.apiSecret),
    };
  }

  /** §9.2 Google Drive: resumable session in the user's "Duely" folder. */
  @Post('files/drive-session')
  @HttpCode(200)
  async driveSession(
    @CurrentUser() u: AuthedUser,
    @Body(new ZodPipe(DriveSessionSchema)) b: z.infer<typeof DriveSessionSchema>,
  ) {
    validateFile(b.mime, b.size);
    const acc = await this.google.account(u.userId);
    if (!acc?.refreshTokenEnc || !acc.scopes.includes(DRIVE_SCOPE))
      throw new BadRequestException('Google Drive not granted');
    const api = this.google.api(acc);
    let folderId = acc.driveFolderId;
    if (b.courseId) {
      // Into the course's own folder (Duely › semester › course).
      folderId = await new DriveNotes(this.google).courseFolder(u.userId, b.courseId, api);
    } else if (!folderId) {
      folderId = await api.createDriveFolder('Duely');
      await IntegrationAccountModel.updateOne(
        { _id: acc._id },
        { $set: { driveFolderId: folderId } },
      );
    }
    const uploadUrl = await api.createResumableUpload(folderId, b.name, b.mime, b.size);
    return { uploadUrl };
  }

  /** Delivery URL for a stored file (signed for Cloudinary raw; bearer header for Drive). */
  @Get('files/:id/url')
  async url(@CurrentUser() u: AuthedUser, @Param('id') id: string) {
    const f = await FileAttachmentModel.findOne({
      _id: id,
      userId: u.userId,
      deletedAt: null,
    }).lean();
    if (!f || !f.remoteId) throw new NotFoundException();
    if (f.provider === 'gdrive') {
      const acc = await this.google.account(u.userId);
      if (!acc) throw new NotFoundException();
      const token = await this.google.api(acc).accessToken();
      return {
        url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(String(f.remoteId))}?alt=media`,
        headers: { Authorization: `Bearer ${token}` },
      };
    }
    const c = await this.creds(u.userId);
    if (!c) throw new BadRequestException('Cloudinary is not configured');
    return cloudinaryDownload(
      c,
      String(f.remoteId),
      String(f.mime),
      (f.remoteUrl as string | null | undefined) ?? null,
    );
  }
}
