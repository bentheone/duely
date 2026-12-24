import React, { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ChevronRight, Plus } from 'lucide-react-native';
import {
  COURSE_CATEGORY_LABELS,
  EXAM_TYPE_LABELS,
  componentsFor,
  courseStanding,
  defaultComponentFor,
  formatMark,
  formatShortDate,
  gradingOf,
  neededFor,
  type CourseCategory,
  type Mark,
} from '@duely/shared';
import {
  Chip,
  CourseLabel,
  Empty,
  FieldRow,
  Gap,
  Input,
  OptionList,
  PillButton,
  RowView,
  Screen,
  Segmented,
  Sheet,
  SmallButton,
  T,
} from '@/components/ui';
import { deleteMark, saveMark, setCourseGrades } from '@/features/actions';
import { componentsText, markSummary, numText, parseNumber } from '@/features/grades';
import { useAllCourses, useExams, useMarks, useSemesters } from '@/lib/db/queries';
import { useSettings, useTz } from '@/lib/store';
import { FONTS, useTheme } from '@/lib/theme';

type Draft = {
  id?: string;
  component: string;
  title: string;
  score: string;
  outOf: string;
  examId: string | null;
  at: number | null;
};

/** One course's marks: each part (Midterm 30 · CAT 30 · Final exam 40), its marks, the course mark and what's left to reach the aim. */
export default function CourseGrades() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { c } = useTheme();
  const tz = useTz();
  const grading = gradingOf(useSettings());
  const courses = useAllCourses();
  const semesters = useSemesters();
  const course = courses.find((x) => x.id === id) ?? null;
  const allMarks = useMarks();
  const exams = useExams();
  const marks = useMemo(() => allMarks.filter((m) => m.courseId === id), [allMarks, id]);
  const courseExams = useMemo(() => exams.filter((e) => e.courseId === id), [exams, id]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [examSheet, setExamSheet] = useState(false);
  const [retakeSheet, setRetakeSheet] = useState(false);
  const [credits, setCredits] = useState(numText(course?.credits));
  const [official, setOfficial] = useState(numText(course?.finalMark));

  if (!course) {
    return (
      <Screen back>
        <Empty title="Course not found" />
      </Screen>
    );
  }
  const parts = componentsFor(course, grading);
  const standing = courseStanding(course, marks, grading);
  const sum = markSummary(standing, grading);
  const need = grading.target != null ? neededFor(standing, grading.target, grading) : null;
  const leftParts = standing.components.filter((p) => p.share == null && p.weight > 0);
  const semName = (sid: string) => semesters.find((s) => s.id === sid)?.name ?? '';
  const earlier = courses.filter(
    (x) =>
      x.id !== course.id &&
      x.semesterId !== course.semesterId &&
      (x.code === course.code || x.shortName === course.shortName || x.id === course.retakeOfId),
  );
  const retakeOf = course.retakeOfId ? courses.find((x) => x.id === course.retakeOfId) : null;

  const needLine = () => {
    if (!need || grading.target == null) return null;
    const aim = formatMark(grading.target);
    const where =
      leftParts.length === 1
        ? `in the ${leftParts[0]!.label.toLowerCase()}`
        : `on the parts left (${leftParts.map((p) => p.label).join(', ')})`;
    if (need.alreadyMet) return `You've already banked enough for ${aim}.`;
    if (!need.possible)
      return `${aim} is out of reach now. The most this course can reach is ${formatMark(standing.banked + (need.remainingWeight / standing.totalWeight) * grading.outOf)}.`;
    const pts =
      leftParts.length === 1
        ? ` (${formatMark(need.share * leftParts[0]!.weight, 1)} of ${leftParts[0]!.weight})`
        : '';
    return `For ${aim}, you need ${Math.ceil(need.share * 100)}% ${where}${pts}.`;
  };

  const openNew = (component: string) =>
    setDraft({ component, title: '', score: '', outOf: '', examId: null, at: Date.now() });
  const openEdit = (m: Mark) =>
    setDraft({
      id: m.id,
      component: m.component,
      title: m.title,
      score: numText(m.score),
      outOf: numText(m.outOf),
      examId: m.examId ?? null,
      at: m.at ?? null,
    });
  const score = draft ? parseNumber(draft.score) : null;
  const outOf = draft ? parseNumber(draft.outOf) : null;
  const draftOk = !!draft && score != null && outOf != null && outOf > 0 && score <= outOf;

  const saveDraft = () => {
    if (!draft || score == null || outOf == null) return;
    saveMark({
      id: draft.id,
      courseId: course.id,
      component: draft.component,
      title: draft.title.trim(),
      score,
      outOf,
      examId: draft.examId,
      at: draft.at,
    });
    setDraft(null);
  };

  return (
    <Screen back>
      <T v="display">{course.shortName}</T>
      <Gap h={6} />
      <CourseLabel
        color={course.color}
        name={[course.code, semName(course.semesterId)].filter(Boolean).join(' · ') || course.title}
      />
      <Gap h={20} />
      <RowView gap={6} style={{ alignItems: 'baseline' }}>
        <T
          style={{ fontFamily: FONTS.display, fontSize: 40, lineHeight: 44 }}
          tone={standing.passed === false ? 'danger' : undefined}
        >
          {sum.value}
        </T>
        <T tone="muted">/ {grading.outOf}</T>
      </RowView>
      <T v="small" tone="muted">
        {sum.label}
        {standing.passed === false ? ' · below the pass mark' : ''}
      </T>
      {needLine() ? (
        <>
          <Gap h={10} />
          <T v="meta">{needLine()}</T>
        </>
      ) : null}
      <Gap h={24} />

      {standing.components.map((p) => {
        const list = marks.filter((m) => m.component === p.key);
        return (
          <View key={p.key} style={{ marginBottom: 20 }}>
            <RowView style={{ justifyContent: 'space-between' }}>
              <T v="heading">
                {p.label} <T tone="muted">· {p.weight}</T>
                {list.length > 1 ? (
                  <T v="small" tone="faint">
                    {p.combine === 'average' ? '  averaged' : '  added up'}
                  </T>
                ) : null}
              </T>
              <T v="item" tone={p.points == null ? 'faint' : undefined}>
                {p.points == null ? `– / ${p.weight}` : `${formatMark(p.points, 1)} / ${p.weight}`}
              </T>
            </RowView>
            {list.map((m) => (
              <Pressable
                key={m.id}
                accessibilityRole="button"
                accessibilityHint="Edit mark"
                onPress={() => openEdit(m)}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  minHeight: 48,
                  opacity: pressed ? 0.6 : 1,
                })}
              >
                <View style={{ flex: 1 }}>
                  <T>{m.title || p.label}</T>
                  {m.at ? (
                    <T v="small" tone="faint">
                      {formatShortDate(m.at, tz)}
                    </T>
                  ) : null}
                </View>
                <T tone="muted">
                  {formatMark(m.score)} / {formatMark(m.outOf)}
                </T>
                <ChevronRight size={16} color={c.faint} />
              </Pressable>
            ))}
            <Pressable
              accessibilityRole="button"
              onPress={() => openNew(p.key)}
              style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}
            >
              <Plus size={16} color={c.muted} />
              <T v="meta" tone="muted">
                Add {p.label.toLowerCase()} mark
              </T>
            </Pressable>
          </View>
        );
      })}
      {standing.stray ? (
        <T v="small" tone="faint">
          {standing.stray} {standing.stray === 1 ? 'mark is' : 'marks are'} for a part this course
          no longer has, so {standing.stray === 1 ? 'it' : 'they'} don't count.
        </T>
      ) : null}

      <Gap h={16} />
      <T v="heading">Course details</T>
      <Gap h={12} />
      <View style={{ gap: 12 }}>
        <Input
          placeholder="Credits (e.g. 4)"
          value={credits}
          onChangeText={setCredits}
          onEndEditing={() => setCourseGrades(course.id, { credits: parseNumber(credits) })}
          onBlur={() => setCourseGrades(course.id, { credits: parseNumber(credits) })}
          keyboardType="decimal-pad"
          accessibilityLabel="Credits"
        />
        <Segmented<CourseCategory>
          options={(['major', 'general', 'elective'] as const).map((v) => ({
            value: v,
            label: v === 'general' ? 'General' : COURSE_CATEGORY_LABELS[v],
          }))}
          value={course.category ?? 'major'}
          onChange={(v) => setCourseGrades(course.id, { category: v })}
        />
        <T v="small" tone="muted">
          Major courses count toward your major average. All courses count toward your overall
          average.
        </T>
        <Input
          placeholder={`Official mark, out of ${grading.outOf} (optional)`}
          value={official}
          onChangeText={setOfficial}
          onEndEditing={() => setCourseGrades(course.id, { finalMark: parseNumber(official) })}
          onBlur={() => setCourseGrades(course.id, { finalMark: parseNumber(official) })}
          keyboardType="decimal-pad"
          accessibilityLabel="Official mark"
        />
        <T v="small" tone="muted">
          The mark on your transcript. When it's filled in, it's used instead of the one Duely works
          out.
        </T>
      </View>
      <Gap h={8} />
      <FieldRow
        label="Retake of"
        value={retakeOf ? `${retakeOf.shortName} · ${semName(retakeOf.semesterId)}` : 'None'}
        onPress={() => setRetakeSheet(true)}
      />
      <FieldRow
        label="Mark parts"
        value={
          course.gradingComponents?.length
            ? componentsText({ components: parts })
            : `${grading.name} · ${componentsText(grading)}`
        }
        onPress={() => router.push(`/grading?course=${course.id}`)}
      />

      <Sheet
        visible={!!draft}
        onClose={() => setDraft(null)}
        title={draft?.id ? 'Edit mark' : 'New mark'}
      >
        {draft ? (
          <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {parts.map((p) => (
                <Chip
                  key={p.key}
                  label={p.label}
                  selected={draft.component === p.key}
                  onPress={() => setDraft({ ...draft, component: p.key })}
                />
              ))}
            </View>
            <Gap h={12} />
            <Input
              placeholder="Name (e.g. CAT 1)"
              value={draft.title}
              onChangeText={(t) => setDraft({ ...draft, title: t })}
              accessibilityLabel="Mark name"
            />
            <Gap h={12} />
            <RowView>
              <Input
                style={{ flex: 1 }}
                placeholder="Score"
                value={draft.score}
                onChangeText={(t) => setDraft({ ...draft, score: t })}
                keyboardType="decimal-pad"
                accessibilityLabel="Score"
              />
              <T tone="muted">out of</T>
              <Input
                style={{ flex: 1 }}
                placeholder="Total"
                value={draft.outOf}
                onChangeText={(t) => setDraft({ ...draft, outOf: t })}
                keyboardType="decimal-pad"
                accessibilityLabel="Out of"
              />
            </RowView>
            {score != null && outOf != null && score > outOf ? (
              <T v="small" tone="danger" style={{ marginTop: 8 }}>
                The score is higher than the total.
              </T>
            ) : null}
            {courseExams.length ? (
              <FieldRow
                label="From an exam"
                value={(() => {
                  const e = courseExams.find((x) => x.id === draft.examId);
                  return e
                    ? `${EXAM_TYPE_LABELS[e.type]} · ${formatShortDate(e.startsAt, tz)}`
                    : 'None';
                })()}
                onPress={() => setExamSheet(true)}
              />
            ) : null}
            <Gap h={20} />
            <PillButton title="Save" disabled={!draftOk} onPress={saveDraft} />
            {draft.id ? (
              <>
                <Gap h={10} />
                <SmallButton
                  title="Delete mark"
                  onPress={() => {
                    deleteMark(draft.id!);
                    setDraft(null);
                  }}
                />
              </>
            ) : null}
          </>
        ) : null}
      </Sheet>

      <Sheet visible={examSheet} onClose={() => setExamSheet(false)} title="From an exam">
        <OptionList
          options={[
            { value: '', label: 'None' },
            ...courseExams.map((e) => ({
              value: e.id,
              label: `${EXAM_TYPE_LABELS[e.type]} · ${formatShortDate(e.startsAt, tz)}`,
            })),
          ]}
          value={draft?.examId ?? ''}
          onSelect={(v) => {
            const e = courseExams.find((x) => x.id === v);
            if (draft)
              setDraft({
                ...draft,
                examId: e?.id ?? null,
                at: e?.startsAt ?? draft.at,
                component: e ? defaultComponentFor(e.type, parts) : draft.component,
                title: draft.title || (e ? EXAM_TYPE_LABELS[e.type] : ''),
              });
            setExamSheet(false);
          }}
        />
      </Sheet>

      <Sheet
        visible={retakeSheet}
        onClose={() => setRetakeSheet(false)}
        title="This course retakes"
      >
        <T v="small" tone="muted">
          Once this course has a mark{grading.passMark != null ? ' that passes' : ''}, the earlier
          one leaves your averages.
        </T>
        <Gap h={12} />
        <OptionList
          options={[
            { value: '', label: 'None' },
            ...earlier.map((x) => ({
              value: x.id,
              label: x.shortName,
              color: x.color,
              hint: semName(x.semesterId),
            })),
          ]}
          value={course.retakeOfId ?? ''}
          onSelect={(v) => {
            setCourseGrades(course.id, { retakeOfId: v || null });
            setRetakeSheet(false);
          }}
        />
        {!earlier.length ? (
          <T v="small" tone="faint">
            No course with the same code or name in another semester.
          </T>
        ) : null}
      </Sheet>
    </Screen>
  );
}
