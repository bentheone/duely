import React, { useEffect } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { QuickAdd, type StagedFile } from '@/features/QuickAdd';
import type { QuickAddValues } from '@/features/useQuickAdd';
import { createAssignment, createExam, logMissed } from '@/features/actions';
import { useCourses } from '@/lib/db/queries';
import { addLocalFile, pickFilesToStage, scanToPdfFile } from '@/lib/files';
import { useSettings, useTz } from '@/lib/store';
import { useWide } from '@/lib/layout';
import { SPACE, useTheme } from '@/lib/theme';

/** Full-screen modal from +, widget (duely://quick-add) and class-end notifications. Saves offline. */
export default function QuickAddScreen() {
  const { courseId, classSessionId } = useLocalSearchParams<{
    courseId?: string;
    classSessionId?: string;
  }>();
  const { active } = useCourses();
  const tz = useTz();
  const settings = useSettings();

  async function onSave(v: QuickAddValues, files: StagedFile[]) {
    if (!v.courseId) return;
    let owner: { type: 'assignment' | 'exam'; id: string };
    if (v.mode === 'exam') {
      const e = createExam({
        courseId: v.courseId,
        type: v.examType,
        startsAt: v.dueAt!,
        room: v.room?.trim() || null,
        notes: v.title && v.title !== 'Exam' ? v.title : '',
      });
      owner = { type: 'exam', id: e.id };
    } else {
      const a = createAssignment({
        courseId: v.courseId,
        title: v.title.trim(),
        dueAt: v.dueAt ?? null,
        kind: v.kind,
        submission: v.submission,
        reminderOffsets: v.reminderOffsets,
        group:
          v.kind === 'group' ? { members: [], meetings: [], myPart: null, chatLink: null } : null,
      });
      owner = { type: 'assignment', id: a.id };
    }
    for (const f of files) await addLocalFile(owner, f);
    if (courseId) logMissed(v.courseId, 'added', classSessionId);
    if (router.canGoBack()) router.back();
    else router.replace('/today');
  }

  // Big screens: a centred dialog over the current screen; Escape or a click outside closes it.
  const wide = useWide();
  const { c } = useTheme();
  const close = () => (router.canGoBack() ? router.back() : router.replace('/today'));
  useEffect(() => {
    if (!wide) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    // Capture phase: the text field would otherwise keep Escape to itself.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [wide]);

  const form = (
    <QuickAdd
      courses={active}
      tz={tz}
      defaultOffsets={settings.reminders.dueOffsets}
      prefillCourseId={courseId || undefined}
      onSave={onSave}
      pickFiles={pickFilesToStage}
      scan={Platform.OS === 'web' ? undefined : scanToPdfFile}
    />
  );
  if (!wide) return form;
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Pressable
        accessibilityLabel="Close quick add"
        onPress={close}
        style={{
          position: 'absolute',
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          backgroundColor: c.overlay,
        }}
      />
      <View
        style={{
          width: 640,
          height: '86%',
          maxHeight: 760,
          borderRadius: SPACE.radiusCard,
          overflow: 'hidden',
          backgroundColor: c.bg,
        }}
      >
        {form}
      </View>
    </View>
  );
}
