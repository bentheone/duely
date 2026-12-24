import React, { useMemo, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { COURSE_CATEGORY_LABELS, buildTranscript, formatMark, gradingOf } from '@duely/shared';
import { Card, Chip, Dot, Empty, Gap, RowView, Screen, SmallButton, T } from '@/components/ui';
import { markSummary } from '@/features/grades';
import { useActiveSemester, useAllCourses, useMarks, useSemesters } from '@/lib/db/queries';
import { useSettings } from '@/lib/store';
import { FONTS, useTheme } from '@/lib/theme';

/** Grades: a semester's course marks and averages, the overall and major averages, the aim. */
export default function Grades() {
  const { c } = useTheme();
  const settings = useSettings();
  const grading = gradingOf(settings);
  const semesters = useSemesters();
  const active = useActiveSemester();
  const courses = useAllCourses();
  const marks = useMarks();
  const [semId, setSemId] = useState<string | null>(null);
  const shownId = semId ?? active?.id ?? semesters[semesters.length - 1]?.id ?? null;

  const t = useMemo(() => buildTranscript({ semesters, courses, marks, grading }), [semesters, courses, marks, grading]);
  const sem = t.semesters.find((s) => s.semester.id === shownId) ?? null;
  const target = grading.target;
  const gap = target != null && t.average != null ? target - t.average : null;

  return (
    <Screen back>
      <T v="display">Grades</T>
      <Gap h={16} />
      {t.semesters.length > 1 ? (
        <>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {t.semesters.map((s) => (
              <Chip key={s.semester.id} label={s.semester.name} selected={s.semester.id === shownId} onPress={() => setSemId(s.semester.id)} />
            ))}
          </View>
          <Gap h={20} />
        </>
      ) : null}

      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 24, flexWrap: 'wrap' }}>
        <View>
          <RowView gap={6} style={{ alignItems: 'baseline' }}>
            <T style={{ fontFamily: FONTS.display, fontSize: 40, lineHeight: 44 }}>{formatMark(sem?.average)}</T>
            <T tone="muted">/ {grading.outOf}</T>
          </RowView>
          <T v="small" tone="muted">
            {sem ? `${sem.semester.name} average · ${sem.creditsGraded} credits graded` : 'Semester average'}
          </T>
        </View>
        <View style={{ gap: 2, paddingBottom: 2 }}>
          <T v="meta">Overall {formatMark(t.average)}</T>
          <T v="meta" tone="muted">
            Major {formatMark(t.majorAverage)}
          </T>
        </View>
      </View>
      {target != null ? (
        <>
          <Gap h={10} />
          <T v="meta" tone="muted">
            {gap == null
              ? `Aiming for ${formatMark(target)} overall.`
              : gap <= 0
                ? `You're at or above your aim of ${formatMark(target)}.`
                : `${formatMark(gap)} to go to your aim of ${formatMark(target)}.`}
          </T>
        </>
      ) : null}
      <Gap h={24} />

      {!sem || !sem.rows.length ? (
        <Empty title="No courses yet" hint="Add courses on the Courses screen, then their marks show up here." />
      ) : (
        sem.rows.map((r) => {
          const sum = markSummary(r.standing, grading);
          const meta = [
            r.credits != null ? `${r.credits} ${r.credits === 1 ? 'credit' : 'credits'}` : 'Add credits',
            r.category ? COURSE_CATEGORY_LABELS[r.category] : null,
            r.replaced ? 'Retaken' : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <Pressable
              key={r.course.id}
              accessibilityRole="button"
              accessibilityLabel={`${r.course.shortName}, ${sum.label} ${sum.value}`}
              onPress={() => router.push(`/course-grades/${r.course.id}`)}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, paddingVertical: 10, opacity: pressed ? 0.6 : 1 })}
            >
              <Dot color={r.course.color} size={10} />
              <View style={{ flex: 1 }}>
                <T style={{ fontFamily: FONTS.semibold, fontSize: 18 }}>{r.course.shortName}</T>
                <T v="meta" tone={r.credits == null ? 'faint' : 'muted'}>
                  {meta}
                </T>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <T v="item" tone={r.passed === false ? 'danger' : undefined} style={r.replaced ? { color: c.faint } : undefined}>
                  {sum.value}
                </T>
                {!r.standing.official && r.standing.computed == null && r.standing.soFar != null ? (
                  <T v="small" tone="faint">
                    so far
                  </T>
                ) : null}
              </View>
              <ChevronRight size={16} color={c.faint} />
            </Pressable>
          );
        })
      )}

      <Gap h={24} />
      <Card onPress={() => router.push('/transcript')} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ gap: 2 }}>
          <T>Transcript</T>
          <T v="small" tone="muted">
            Every semester · {t.creditsEarned} credits earned
          </T>
        </View>
        <ChevronRight size={18} color={c.muted} />
      </Card>
      <Gap h={12} />
      <View style={{ gap: 10 }}>
        {sem ? (
          <SmallButton title={Platform.OS === 'web' ? `${sem.semester.name} bulletin (PDF)` : `${sem.semester.name} bulletin`} onPress={() => router.push(`/transcript?semester=${sem.semester.id}`)} />
        ) : null}
        <SmallButton title={`Grading rules · ${grading.name}`} onPress={() => router.push('/grading')} />
      </View>
    </Screen>
  );
}
