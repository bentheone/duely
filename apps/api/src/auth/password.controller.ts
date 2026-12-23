import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import {
  AuthEmailLoginSchema,
  AuthEmailRegisterSchema,
  DEFAULT_SETTINGS,
  DEFAULT_TIMEZONE,
  PasswordForgotSchema,
  PasswordResetSchema,
  uuidv7,
} from '@duely/shared';
import { Public, ZodPipe } from '../common/http';
import { hashPassword, randomToken, sha256, verifyPassword } from '../common/crypto';
import {
  IntegrationAccountModel,
  LOCAL_SUB_PREFIX,
  PasswordCredentialModel,
  UserModel,
} from '../db/models';
import { MAILER, brandedEmail, type Mailer } from '../mail/mailer';
import { webOrigins } from '../config';
import { toPublicUser } from '../me/me.controller';
import { TokensService } from './tokens.service';

const VERIFY_TTL = 24 * 60 * 60 * 1000;
const RESET_TTL = 30 * 60 * 1000;
const MAX_FAILS = 10;
const LOCK_MS = 15 * 60 * 1000;

/** Where emailed links open: the web app, which finishes the step and signs the person in. */
function linkBase(): string {
  const origin = webOrigins().find((o) => o.startsWith('https://'));
  if (!origin)
    throw new ServiceUnavailableException('Email sign-in needs a web app address (WEB_ORIGINS)');
  return origin;
}

/**
 * Email and password sign-in, next to Google sign-in. Emails are confirmed by a link before the
 * account can sign in, because admin and owner rights are given by email address.
 */
@Controller('auth')
export class PasswordAuthController {
  constructor(
    private readonly tokens: TokensService,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  private requireMail() {
    if (!this.mailer.configured)
      throw new ServiceUnavailableException(
        'Email sign-up isn’t set up yet. Sign in with Google for now.',
      );
  }

  private async sendVerify(email: string, name: string, token: string) {
    const url = `${linkBase()}/verify-email?token=${encodeURIComponent(token)}`;
    await this.mailer.send({
      to: email,
      subject: 'Confirm your email for Duely',
      text: `Hi ${name},\n\nOpen this link to confirm your email and finish signing up for Duely:\n${url}\n\nThe link works for 24 hours. If you didn't sign up, ignore this email.`,
      html: brandedEmail({
        title: 'Confirm your email',
        lines: [
          `Hi ${name},`,
          'Tap the button to confirm your email and finish signing up for Duely. The link works for 24 hours.',
        ],
        button: { label: 'Confirm email', url },
      }),
    });
  }

  private async authResponse(userId: string) {
    const tokens = await this.tokens.issue(userId);
    const user = await UserModel.findById(userId).lean();
    const integ = await IntegrationAccountModel.findOne({ userId }).lean();
    return {
      ...tokens,
      user: toPublicUser(user!),
      google: {
        connected: !!integ?.refreshTokenEnc,
        scopes: integ?.scopes ?? [],
        calendarsConfigured: !!integ?.calendarsConfigured,
      },
    };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  @HttpCode(202)
  async register(
    @Body(new ZodPipe(AuthEmailRegisterSchema)) body: z.infer<typeof AuthEmailRegisterSchema>,
  ) {
    this.requireMail();
    const now = Date.now();
    const existing = await PasswordCredentialModel.findOne({ email: body.email }).lean();
    if (existing?.verifiedAt)
      throw new ConflictException('An account with this email already exists. Sign in instead.');
    const google = await UserModel.findOne({
      email: body.email,
      googleSub: { $not: new RegExp(`^${LOCAL_SUB_PREFIX}`) },
    }).lean();
    if (google)
      throw new ConflictException('This email signs in with Google. Use “Sign in with Google”.');

    const token = randomToken();
    const hash = await hashPassword(body.password);
    if (existing) {
      // Not confirmed yet: take the newest password and send a fresh link.
      await PasswordCredentialModel.updateOne(
        { _id: existing._id },
        {
          $set: {
            hash,
            verifyHash: sha256(token),
            verifyExpiresAt: now + VERIFY_TTL,
            updatedAt: now,
          },
        },
      );
      await UserModel.updateOne(
        { _id: existing.userId },
        { $set: { name: body.name, updatedAt: now } },
      );
    } else {
      const userId = uuidv7();
      await UserModel.create({
        _id: userId,
        googleSub: `${LOCAL_SUB_PREFIX}${userId}`,
        email: body.email,
        name: body.name,
        avatarUrl: null,
        timezone: body.timezone ?? DEFAULT_TIMEZONE,
        settings: structuredClone(DEFAULT_SETTINGS),
        createdAt: now,
        updatedAt: now,
      });
      await PasswordCredentialModel.create({
        _id: uuidv7(),
        userId,
        email: body.email,
        hash,
        verifiedAt: null,
        verifyHash: sha256(token),
        verifyExpiresAt: now + VERIFY_TTL,
        createdAt: now,
        updatedAt: now,
      });
    }
    await this.sendVerify(body.email, body.name, token);
    return { status: 'verify-email' as const };
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('email/verify')
  @HttpCode(200)
  async verify(
    @Body(new ZodPipe(PasswordResetSchema.pick({ token: true }))) body: { token: string },
  ) {
    const now = Date.now();
    const cred = await PasswordCredentialModel.findOne({ verifyHash: sha256(body.token) }).lean();
    if (!cred || (cred.verifyExpiresAt ?? 0) < now)
      throw new BadRequestException('This link has expired. Sign up again to get a new one.');
    await PasswordCredentialModel.updateOne(
      { _id: cred._id },
      {
        $set: {
          verifiedAt: cred.verifiedAt ?? now,
          verifyHash: null,
          verifyExpiresAt: null,
          updatedAt: now,
        },
      },
    );
    return this.authResponse(cred.userId);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body(new ZodPipe(AuthEmailLoginSchema)) body: z.infer<typeof AuthEmailLoginSchema>) {
    const now = Date.now();
    const cred = await PasswordCredentialModel.findOne({ email: body.email }).lean();
    const wrong = new UnauthorizedException('Email or password is wrong.');
    if (!cred) {
      await hashPassword(body.password); // same timing as a real check
      throw wrong;
    }
    if ((cred.lockedUntil ?? 0) > now)
      throw new HttpException(
        'Too many tries. Wait 15 minutes, or reset your password.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    if (!(await verifyPassword(body.password, cred.hash))) {
      const fails = (cred.failedCount ?? 0) + 1;
      await PasswordCredentialModel.updateOne(
        { _id: cred._id },
        {
          $set: {
            failedCount: fails >= MAX_FAILS ? 0 : fails,
            lockedUntil: fails >= MAX_FAILS ? now + LOCK_MS : null,
            updatedAt: now,
          },
        },
      );
      throw wrong;
    }
    if (!cred.verifiedAt) {
      if (this.mailer.configured) {
        const token = randomToken();
        await PasswordCredentialModel.updateOne(
          { _id: cred._id },
          { $set: { verifyHash: sha256(token), verifyExpiresAt: now + VERIFY_TTL } },
        );
        const user = await UserModel.findById(cred.userId).lean();
        await this.sendVerify(cred.email, user?.name ?? '', token);
      }
      throw new ForbiddenException({
        code: 'email-not-verified',
        message: 'Confirm your email first. We sent you a new link.',
      });
    }
    await PasswordCredentialModel.updateOne(
      { _id: cred._id },
      { $set: { failedCount: 0, lockedUntil: null } },
    );
    return this.authResponse(cred.userId);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password/forgot')
  @HttpCode(204)
  async forgot(
    @Body(new ZodPipe(PasswordForgotSchema)) body: z.infer<typeof PasswordForgotSchema>,
  ) {
    this.requireMail();
    const cred = await PasswordCredentialModel.findOne({ email: body.email }).lean();
    if (!cred) return; // same answer either way, so nobody can test which emails have accounts
    const now = Date.now();
    const token = randomToken();
    await PasswordCredentialModel.updateOne(
      { _id: cred._id },
      { $set: { resetHash: sha256(token), resetExpiresAt: now + RESET_TTL, updatedAt: now } },
    );
    const url = `${linkBase()}/reset-password?token=${encodeURIComponent(token)}`;
    await this.mailer.send({
      to: cred.email,
      subject: 'Reset your Duely password',
      text: `Open this link to choose a new Duely password:\n${url}\n\nThe link works for 30 minutes. If you didn't ask for this, ignore this email.`,
      html: brandedEmail({
        title: 'Reset your password',
        lines: [
          'Tap the button to choose a new Duely password. The link works for 30 minutes.',
          "If you didn't ask for this, you can ignore this email.",
        ],
        button: { label: 'Choose a new password', url },
      }),
    });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('password/reset')
  @HttpCode(200)
  async reset(@Body(new ZodPipe(PasswordResetSchema)) body: z.infer<typeof PasswordResetSchema>) {
    const now = Date.now();
    const cred = await PasswordCredentialModel.findOne({ resetHash: sha256(body.token) }).lean();
    if (!cred || (cred.resetExpiresAt ?? 0) < now)
      throw new BadRequestException('This link has expired. Ask for a new one.');
    await PasswordCredentialModel.updateOne(
      { _id: cred._id },
      {
        $set: {
          hash: await hashPassword(body.password),
          resetHash: null,
          resetExpiresAt: null,
          verifiedAt: cred.verifiedAt ?? now, // the link proves the email
          failedCount: 0,
          lockedUntil: null,
          updatedAt: now,
        },
      },
    );
    await this.tokens.revokeAll(cred.userId);
    return this.authResponse(cred.userId);
  }
}
