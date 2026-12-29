import { Linking } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { DriveStatus } from '@duely/shared';
import { api } from '@/lib/api';
import { grantDriveScope } from '@/lib/auth';
import { DEMO } from '@/lib/demo';
import { useApp } from '@/lib/store';
import { syncNow } from '@/lib/sync/engine';

/**
 * Notes in Google Drive: Duely makes Duely › semester › course folders and saves lecture notes as
 * Google Docs. With the drive.file permission Duely only sees what it made or what the student picks.
 */
export const DRIVE_KEY = ['drive'] as const;

export function useDriveStatus(enabled = true) {
  const signedIn = useApp((s) => s.signedIn && s.online) && !DEMO;
  return useQuery({
    queryKey: DRIVE_KEY,
    queryFn: () => api<DriveStatus>('/drive'),
    enabled: enabled && signedIn,
    staleTime: 60_000,
  });
}

/**
 * Asks Google for Drive access if Duely doesn't have it yet. False when the student said no. When the
 * status hasn't loaded yet (a quick tap), it is read first so Google isn't asked for nothing.
 */
async function ensureGranted(status: DriveStatus | undefined): Promise<boolean> {
  const s = status ?? (await api<DriveStatus>('/drive').catch(() => undefined));
  if (s?.granted) return true;
  return grantDriveScope();
}

/** Makes (or finds) the course's Drive folder, then opens it. */
export async function openCourseFolder(courseId: string, status: DriveStatus | undefined): Promise<string | null> {
  if (!(await ensureGranted(status))) return null;
  await syncNow(); // the server needs the course (and its semester) before it can name the folders
  const { url } = await api<{ url: string }>(`/drive/courses/${courseId}/folder`, { method: 'POST' });
  await Linking.openURL(url);
  return url;
}

/** Saves the lecture's notes as a Google Doc in its course folder (the same doc is updated next time). */
export async function saveLectureToDrive(lectureId: string, status: DriveStatus | undefined): Promise<{ url: string; savedAt: number } | null> {
  if (!(await ensureGranted(status))) return null;
  await syncNow();
  return api<{ url: string; savedAt: number }>(`/drive/lectures/${lectureId}`, { method: 'POST' });
}

export function useRefreshDrive() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: DRIVE_KEY });
}
