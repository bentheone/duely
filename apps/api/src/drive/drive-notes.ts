import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  courseFolderName,
  driveDocUrl,
  driveFolderUrl,
  driveName,
  lectureDocName,
  lectureToHtml,
  uuidv7,
  type DriveStatus,
  type FileAttachment,
  type Lecture,
} from '@duely/shared';
import {
  CourseModel,
  DriveLinkModel,
  FileAttachmentModel,
  IntegrationAccountModel,
  LectureModel,
  SemesterModel,
  UserModel,
  type DriveLinkDoc,
} from '../db/models';
import type { GoogleSyncService } from '../google/google-sync.service';
import type { GoogleApi } from '../google/google.client';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/**
 * Notes in Google Drive with the drive.file permission: Duely only sees what it made, so it keeps
 * its own folders (Duely › semester › course) and one Google Doc per lecture, and remembers their ids.
 */
export class DriveNotes {
  constructor(private readonly google: GoogleSyncService) {}

  private async ctx(userId: string) {
    const acc = await this.google.account(userId);
    if (!acc?.refreshTokenEnc || !acc.scopes.includes(DRIVE_SCOPE))
      throw new BadRequestException('Google Drive not granted');
    return { acc, api: this.google.api(acc) };
  }

  private async link(userId: string, kind: DriveLinkDoc['kind'], refId: string) {
    return DriveLinkModel.findOne({ userId, kind, refId }).lean();
  }

  private async saveLink(userId: string, kind: DriveLinkDoc['kind'], refId: string, driveId: string) {
    await DriveLinkModel.updateOne(
      { userId, kind, refId },
      { $set: { driveId, savedAt: Date.now() }, $setOnInsert: { _id: uuidv7() } },
      { upsert: true },
    );
  }

  /** The Duely folder (the same one file uploads already use). */
  private async root(api: GoogleApi, acc: { _id: unknown; driveFolderId?: string | null }) {
    const id = await api.ensureDriveFolder({ id: acc.driveFolderId ?? null, name: 'Duely', parentId: null });
    if (id !== acc.driveFolderId)
      await IntegrationAccountModel.updateOne({ _id: acc._id }, { $set: { driveFolderId: id } });
    return id;
  }

  /** Duely › semester › course, made or renamed as needed. */
  async courseFolder(userId: string, courseId: string, api?: GoogleApi): Promise<string> {
    const c = api ? { api, acc: await this.google.account(userId) } : await this.ctx(userId);
    if (!c.acc) throw new BadRequestException('Google Drive not granted');
    const course = await CourseModel.findOne({ _id: courseId, userId, deletedAt: null }).lean();
    if (!course) throw new NotFoundException('Course not found');
    const semester = await SemesterModel.findOne({ _id: course.semesterId, userId }).lean();
    const rootId = await this.root(c.api, c.acc);
    const semId = semester
      ? await c.api.ensureDriveFolder({
          id: (await this.link(userId, 'semester', String(semester._id)))?.driveId ?? null,
          name: driveName(String(semester.name), 'Semester'),
          parentId: rootId,
        })
      : rootId;
    if (semester) await this.saveLink(userId, 'semester', String(semester._id), semId);
    const prev = await this.link(userId, 'course', courseId);
    const id = await c.api.ensureDriveFolder({
      id: prev?.driveId ?? null,
      name: courseFolderName({ shortName: String(course.shortName), code: (course.code as string) ?? '' }),
      parentId: semId,
    });
    if (id !== prev?.driveId) await this.saveLink(userId, 'course', courseId, id);
    return id;
  }

  async courseFolderUrl(userId: string, courseId: string) {
    return { url: driveFolderUrl(await this.courseFolder(userId, courseId)) };
  }

  /** Saves (or updates) a lecture's notes as a Google Doc in its course folder. */
  async saveLecture(userId: string, lectureId: string) {
    const { api } = await this.ctx(userId);
    const l = (await LectureModel.findOne({ _id: lectureId, userId, deletedAt: null }).lean()) as unknown as
      | (Lecture & { _id: string })
      | null;
    if (!l) throw new NotFoundException('Lecture not found');
    const course = await CourseModel.findOne({ _id: l.courseId, userId }).lean();
    const user = await UserModel.findById(userId).lean();
    const tz = user?.timezone ?? 'Africa/Kigali';
    const files = (await FileAttachmentModel.find({ userId, ownerType: 'lecture', ownerId: lectureId, deletedAt: null }).lean()) as unknown as (FileAttachment & { _id: string })[];
    const folderId = await this.courseFolder(userId, l.courseId, api);
    const prev = await this.link(userId, 'lecture', lectureId);
    const html = lectureToHtml(
      { title: l.title, at: l.at, topics: l.topics ?? [], blocks: l.blocks ?? [] },
      { courseName: String(course?.shortName ?? 'Course'), tz, files: files.map((f) => ({ ...f, id: f._id })) },
    );
    const id = await api.upsertDriveDoc({ id: prev?.driveId ?? null, name: lectureDocName(l, tz), html, parentId: folderId });
    await this.saveLink(userId, 'lecture', lectureId, id);
    return { url: driveDocUrl(id), savedAt: Date.now() };
  }

  /** Whether Drive is granted, and the links Duely already made (no Drive calls). */
  async status(userId: string): Promise<DriveStatus> {
    const acc = await IntegrationAccountModel.findOne({ userId }).lean();
    const granted = !!acc?.refreshTokenEnc && !!acc.scopes?.includes(DRIVE_SCOPE);
    const links = await DriveLinkModel.find({ userId, kind: { $in: ['course', 'lecture'] } }).lean();
    const courses: DriveStatus['courses'] = {};
    const lectures: DriveStatus['lectures'] = {};
    for (const l of links) {
      if (l.kind === 'course') courses[l.refId] = driveFolderUrl(l.driveId);
      else lectures[l.refId] = { url: driveDocUrl(l.driveId), savedAt: l.savedAt };
    }
    return { granted, rootUrl: acc?.driveFolderId ? driveFolderUrl(acc.driveFolderId) : null, courses, lectures };
  }
}
