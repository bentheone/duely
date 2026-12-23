import React, { useEffect, useMemo } from 'react';
import { Platform, View } from 'react-native';
import { Redirect } from 'expo-router';
import {
  EXAM_TYPE_LABELS,
  STATUS_LABELS,
  formatHHMM,
  formatShortDate,
  isAssignmentOpen,
} from '@duely/shared';
import { CourseLabel, Gap, PillButton, Screen, T } from '@/components/ui';
import { useActiveSemester, useAssignments, useCourses, useExams } from '@/lib/db/queries';
import { useTz } from '@/lib/store';
import { useTheme } from '@/lib/theme';

/**
 * Web/desktop: the semester on one page, by course (open assignments and upcoming exams), to save
 * as a PDF or print with the browser's own dialog.
 */
export default function ExportSemester() {
  const { c } = useTheme();
  const tz = useTz();
  const semester = useActiveSemester();
  const { active } = useCourses();
  const assignments = useAssignments();
  const exams = useExams();
  const now = Date.now();

  const byCourse = useMemo(
    () =>
      active.map((course) => ({
        course,
        assignments: assignments
          .filter((a) => a.courseId === course.id && isAssignmentOpen(a))
          .sort((x, y) => (x.dueAt ?? Infinity) - (y.dueAt ?? Infinity)),
        exams: exams
          .filter((e) => e.courseId === course.id && e.startsAt >= now)
          .sort((x, y) => x.startsAt - y.startsAt),
      })),
    [active, assignments, exams, now],
  );

  // Printing: hide the sidebar and the button, and let the page grow past one screen.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const style = document.createElement('style');
    style.textContent = `@media print {
      #duely-sidebar, #duely-no-print { display: none !important; }
      html, body, #root, #root * { overflow: visible !important; }
      html, body, #root { height: auto !important; }
      #root div { max-height: none !important; }
    }`;
    document.head.appendChild(style);
    return () => style.remove();
  }, []);

  if (Platform.OS !== 'web') return <Redirect href="/" />;
  const when = (t: number) => `${formatShortDate(t, tz)} · ${formatHHMM(t, tz)}`;

  return (
    <Screen
      footer={
        <View nativeID="duely-no-print">
          <PillButton title="Save as PDF" onPress={() => window.print()} />
        </View>
      }
    >
      <T v="display">{semester?.name ?? 'Semester'}</T>
      <T tone="muted">Open assignments and upcoming exams · {formatShortDate(now, tz)}</T>
      <Gap h={28} />
      {byCourse.map(({ course, assignments: as, exams: es }) => (
        <View key={course.id} style={{ marginBottom: 28, breakInside: 'avoid' } as never}>
          <CourseLabel
            color={course.color}
            name={course.code ? `${course.shortName} · ${course.code}` : course.shortName}
          />
          <Gap h={8} />
          {as.length === 0 && es.length === 0 ? (
            <T v="meta" tone="faint">
              Nothing open
            </T>
          ) : null}
          {es.map((e) => (
            <View
              key={e.id}
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                paddingVertical: 6,
                borderBottomWidth: 1,
                borderBottomColor: c.border,
              }}
            >
              <T v="body">{EXAM_TYPE_LABELS[e.type]}</T>
              <T v="meta" tone="muted">
                {when(e.startsAt)}
              </T>
            </View>
          ))}
          {as.map((a) => (
            <View
              key={a.id}
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                gap: 16,
                paddingVertical: 6,
                borderBottomWidth: 1,
                borderBottomColor: c.border,
              }}
            >
              <T v="body" style={{ flex: 1 }}>
                {a.title}
                {a.kind === 'group' ? ' · Group' : ''}
              </T>
              <T v="meta" tone="muted">
                {STATUS_LABELS[a.status]}
              </T>
              <T
                v="meta"
                tone={a.dueAt != null && a.dueAt < now ? 'danger' : 'muted'}
                style={{ width: 150, textAlign: 'right' }}
              >
                {a.dueAt ? when(a.dueAt) : 'No date'}
              </T>
            </View>
          ))}
        </View>
      ))}
    </Screen>
  );
}
