import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { DriveStatus } from '@duely/shared';
import { CurrentUser, type AuthedUser } from '../common/http';
import { GoogleSyncService } from '../google/google-sync.service';
import { DriveNotes } from './drive-notes';

/** Notes in Google Drive: a folder per course under Duely › semester, and lecture notes as Google Docs. */
@Controller('drive')
export class DriveController {
  private readonly notes: DriveNotes;
  constructor(google: GoogleSyncService) {
    this.notes = new DriveNotes(google);
  }

  @Get()
  status(@CurrentUser() u: AuthedUser): Promise<DriveStatus> {
    return this.notes.status(u.userId);
  }

  /** Makes (or finds) the course's folder and returns its link. */
  @Post('courses/:id/folder')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  folder(@CurrentUser() u: AuthedUser, @Param('id') id: string) {
    return this.notes.courseFolderUrl(u.userId, id);
  }

  /** Saves the lecture's notes as a Google Doc in its course folder (updates the same doc next time). */
  @Post('lectures/:id')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  lecture(@CurrentUser() u: AuthedUser, @Param('id') id: string) {
    return this.notes.saveLecture(u.userId, id);
  }
}
