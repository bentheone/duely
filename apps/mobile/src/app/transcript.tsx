import React, { useEffect, useMemo } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { COURSE_CATEGORY_LABELS, buildTranscript, formatMark, formatShortDate, gradingOf, type TranscriptSemester } from '@duely/shared';
import { Dot, Empty, Gap, PillButton, RowView, Screen, T } from '@/components/ui';
import { useAllCourses, useMarks, useSemesters } from '@/lib/db/queries';
import { useApp, useSettings, useTz } from '@/lib/store';
import { useTheme } from '@/lib/theme';

/**
 * Transcript: every semester with its courses, credits, marks and averages, plus the overall and major
 * averages. With ?semester=id it's that semester's bulletin, with each course's parts. On web/desktop
 * it saves as a PDF with the browser's print dialog.
 */
export default function TranscriptScreen() {
  const { semester: semesterId } = useLocalSearchParams<{ semester?: string }>();
  const { c } = useTheme();
  const tz = useTz();
  const grading = gradingOf(useSettings());
  const semesters = useSemesters();
  const courses = useAllCourses();
  const marks = useMarks();
  const name = useApp((s) => s.user?.name ?? '');
  const t = useMemo(() => buildTranscript({ semesters, courses, marks, grading }), [semesters, courses, marks, grading]);
  const shown = semesterId ? t.semesters.filter((s) => s.semester.id === semesterId) : t.semesters;
  const bulletin = !!semesterId;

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

  const line = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: c.border };

  const section = (s: TranscriptSemester) => (
    <View key={s.semester.id} style={{ marginBottom: 32, breakInside: 'avoid' } as never}>
      <RowView style={{ justifyContent: 'space-between' }}>
        <T v="heading">{s.semester.name}</T>
        <T v="meta" tone="muted">
          Average {formatMark(s.average)} · Major {formatMark(s.majorAverage)}
        </T>
      </RowView>
      <Gap h={6} />
      {s.rows.length ? null : (
        <T v="meta" tone="faint">
          No courses
        </T>
      )}
      {s.rows.map((r) => (
        <View key={r.course.id}>
          <Pressable accessibilityRole="button" onPress={() => router.push(`/course-grades/${r.course.id}`)} style={line}>
            <Dot color={r.course.color} />
            <View style={{ flex: 1 }}>
              <T>
                {r.course.title || r.course.shortName}
                {r.replaced ? ' · retaken' : ''}
              </T>
              <T v="small" tone="faint">
                {[r.course.code, r.category ? COURSE_CATEGORY_LABELS[r.category] : null].filter(Boolean).join(' · ')}
              </T>
            </View>
            <T v="meta" tone="muted" style={{ width: 64, textAlign: 'right' }}>
              {r.credits == null ? '–' : `${r.credits} cr`}
            </T>
            <T v="item" tone={r.passed === false ? 'danger' : undefined} style={[{ width: 64, textAlign: 'right' }, r.replaced ? { color: c.faint } : null]}>
              {r.mark == null ? (r.standing.soFar != null ? `${formatMark(r.standing.soFar, 1)}*` : '–') : formatMark(r.mark)}
            </T>
          </Pressable>
          {bulletin && r.standing.coveredWeight > 0 ? (
            <T v="small" tone="muted" style={{ paddingLeft: 20, paddingVertical: 4 }}>
              {r.standing.components.map((p) => `${p.label} ${p.points == null ? '–' : formatMark(p.points, 1)}/${p.weight}`).join(' · ')}
            </T>
          ) : null}
        </View>
      ))}
      <Gap h={6} />
      <T v="small" tone="muted">
        {s.creditsGraded} of {s.creditsTaken} credits graded
      </T>
    </View>
  );

  return (
    <Screen
      back
      footer={
        Platform.OS === 'web' ? (
          <View nativeID="duely-no-print">
            <PillButton title="Save as PDF" onPress={() => window.print()} />
          </View>
        ) : undefined
      }
    >
      <T v="display">{bulletin ? `${shown[0]?.semester.name ?? 'Semester'} bulletin` : 'Transcript'}</T>
      <T tone="muted">
        {[name, `Marks out of ${grading.outOf}`, formatShortDate(Date.now(), tz)].filter(Boolean).join(' · ')}
      </T>
      <Gap h={20} />
      <RowView gap={24} style={{ flexWrap: 'wrap' }}>
        <View>
          <T v="title">{formatMark(bulletin ? shown[0]?.average : t.average)}</T>
          <T v="small" tone="muted">
            {bulletin ? 'Semester average' : 'Overall average'}
          </T>
        </View>
        <View>
          <T v="title">{formatMark(bulletin ? shown[0]?.majorAverage : t.majorAverage)}</T>
          <T v="small" tone="muted">
            Major average
          </T>
        </View>
        {!bulletin ? (
          <View>
            <T v="title">{t.creditsEarned}</T>
            <T v="small" tone="muted">
              Credits earned
            </T>
          </View>
        ) : null}
      </RowView>
      <Gap h={28} />
      {shown.length ? shown.map(section) : <Empty title="Nothing here yet" hint="Add semesters and courses, then their marks." />}
      {shown.some((s) => s.rows.some((r) => r.mark == null && r.standing.soFar != null)) ? (
        <T v="small" tone="faint">
          * Mark so far, from the parts with marks.
        </T>
      ) : null}
    </Screen>
  );
}
