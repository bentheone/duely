import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { T } from '@/components/ui';
import { notify } from '@/lib/dialog';
import { openCourseFolder, useDriveStatus, useRefreshDrive } from '@/lib/drive';
import { useApp } from '@/lib/store';
import { useTheme } from '@/lib/theme';

export function driveError(e: unknown): string {
  const m = (e as Error)?.message ?? '';
  if (/not granted/i.test(m)) return 'Google Drive isn’t connected yet. Try again and allow Drive.';
  if (/network|fetch|offline/i.test(m)) return 'You’re offline. Try again when you’re connected.';
  return 'Google Drive didn’t answer. Try again in a moment.';
}

/** "Notes in Drive" link on a course: makes Duely › semester › course on first use, then opens it. */
export function CourseDriveLink({ courseId }: { courseId: string }) {
  const { c } = useTheme();
  const online = useApp((s) => s.online);
  const status = useDriveStatus();
  const refresh = useRefreshDrive();
  const [busy, setBusy] = useState(false);
  if (!online) return null;
  const has = !!status.data?.courses[courseId];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Opens this course's notes folder in Google Drive"
      disabled={busy}
      onPress={async () => {
        setBusy(true);
        try {
          const url = await openCourseFolder(courseId, status.data);
          if (url) void refresh();
        } catch (e) {
          notify('Drive folder', driveError(e));
        } finally {
          setBusy(false);
        }
      }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, alignSelf: 'flex-start' }}
    >
      <View>
        <T v="meta" tone="muted">
          {busy ? 'Opening Drive…' : has ? 'Notes folder in Drive' : 'Make a notes folder in Drive'}
        </T>
      </View>
      <ChevronRight size={16} color={c.faint} />
    </Pressable>
  );
}
