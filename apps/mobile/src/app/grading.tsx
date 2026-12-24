import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Plus, X } from 'lucide-react-native';
import {
  AUCA_GRADING,
  componentKey,
  gradingOf,
  gradingProblems,
  type GradeComponent,
} from '@duely/shared';
import {
  Gap,
  IconButton,
  Input,
  PillButton,
  RowView,
  Screen,
  SmallButton,
  T,
} from '@/components/ui';
import { setCourseGrades } from '@/features/actions';
import { numText, parseNumber } from '@/features/grades';
import { getRecord } from '@/lib/db/repo';
import { useApp, useSettings } from '@/lib/store';
import { useTheme } from '@/lib/theme';

type Row = { key: string; label: string; weight: string; combine: 'sum' | 'average' };
const toRows = (cs: GradeComponent[]): Row[] =>
  cs.map((x) => ({
    key: x.key,
    label: x.label,
    weight: numText(x.weight),
    combine: x.combine ?? 'sum',
  }));

/**
 * Grading rules. Without ?course: the user's default (scale, pass mark, aim, parts; AUCA by default).
 * With ?course=id: that course's own parts, or back to the default.
 */
export default function Grading() {
  const { course: courseId } = useLocalSearchParams<{ course?: string }>();
  const { c } = useTheme();
  const settings = useSettings();
  const grading = gradingOf(settings);
  const update = useApp((s) => s.updateSettings);
  const course = courseId ? getRecord('courses', courseId) : null;
  const [rows, setRows] = useState<Row[]>(
    toRows(course?.gradingComponents?.length ? course.gradingComponents : grading.components),
  );
  const [name, setName] = useState(grading.name);
  const [outOf, setOutOf] = useState(numText(grading.outOf));
  const [pass, setPass] = useState(numText(grading.passMark));
  const [target, setTarget] = useState(numText(grading.target));

  const components: GradeComponent[] = [];
  for (const r of rows) {
    components.push({
      key:
        r.key ||
        componentKey(
          r.label,
          components.map((x) => x.key),
        ),
      label: r.label.trim(),
      weight: parseNumber(r.weight) ?? 0,
      ...(r.combine === 'average' ? { combine: 'average' as const } : {}),
    });
  }
  const problems = gradingProblems(components);
  const scale = parseNumber(outOf);
  if (!course) {
    if (!name.trim()) problems.push('Give these rules a name.');
    if (!scale || scale <= 0) problems.push('Marks need a scale, like out of 20.');
  }

  const saveIt = () => {
    if (course) setCourseGrades(course.id, { gradingComponents: components });
    else
      update({
        grading: {
          name: name.trim(),
          outOf: scale!,
          passMark: parseNumber(pass),
          target: parseNumber(target),
          components,
        },
      });
    router.back();
  };

  return (
    <Screen
      back
      footer={<PillButton title="Save" disabled={problems.length > 0} onPress={saveIt} />}
    >
      <T v="display">{course ? `${course.shortName} parts` : 'Grading rules'}</T>
      <Gap h={8} />
      <T tone="muted">
        {course
          ? 'How this course\u2019s mark is made up, if it differs from your usual rules.'
          : 'How a course mark is made up and shown. Every course uses these unless it has its own parts.'}
      </T>
      <Gap h={24} />

      {!course ? (
        <>
          <View style={{ gap: 12 }}>
            <Input
              placeholder="Name (e.g. AUCA)"
              value={name}
              onChangeText={setName}
              accessibilityLabel="Rules name"
            />
            <RowView>
              <T style={{ width: 120 }}>Marks out of</T>
              <Input
                style={{ flex: 1 }}
                value={outOf}
                onChangeText={setOutOf}
                keyboardType="decimal-pad"
                accessibilityLabel="Marks out of"
              />
            </RowView>
            <RowView>
              <T style={{ width: 120 }}>Pass mark</T>
              <Input
                style={{ flex: 1 }}
                placeholder="Not set"
                value={pass}
                onChangeText={setPass}
                keyboardType="decimal-pad"
                accessibilityLabel="Pass mark"
              />
            </RowView>
            <RowView>
              <T style={{ width: 120 }}>Your aim</T>
              <Input
                style={{ flex: 1 }}
                placeholder="Overall average you want"
                value={target}
                onChangeText={setTarget}
                keyboardType="decimal-pad"
                accessibilityLabel="Your aim"
              />
            </RowView>
          </View>
          <Gap h={28} />
        </>
      ) : null}

      <T v="heading">Parts of the mark</T>
      <T v="small" tone="muted">
        Each part's share of 100. They need to add up to 100.
      </T>
      <Gap h={12} />
      <View style={{ gap: 10 }}>
        {rows.map((r, i) => (
          <View key={`${r.key}-${i}`} style={{ gap: 4 }}>
            <RowView>
              <Input
                style={{ flex: 2 }}
                placeholder="Part (e.g. CAT)"
                value={r.label}
                onChangeText={(t) =>
                  setRows(rows.map((x, k) => (k === i ? { ...x, label: t } : x)))
                }
                accessibilityLabel={`Part ${i + 1} name`}
              />
              <Input
                style={{ flex: 1 }}
                placeholder="Share"
                value={r.weight}
                onChangeText={(t) =>
                  setRows(rows.map((x, k) => (k === i ? { ...x, weight: t } : x)))
                }
                keyboardType="decimal-pad"
                accessibilityLabel={`Part ${i + 1} share`}
              />
              <IconButton
                label={`Remove ${r.label || 'part'}`}
                size={36}
                filled={false}
                onPress={() => setRows(rows.filter((_, k) => k !== i))}
              >
                <X size={16} color={c.muted} />
              </IconButton>
            </RowView>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${r.label || 'Part'}: marks ${r.combine === 'average' ? 'averaged' : 'added up'}. Change`}
              onPress={() =>
                setRows(
                  rows.map((x, k) =>
                    k === i ? { ...x, combine: x.combine === 'average' ? 'sum' : 'average' } : x,
                  ),
                )
              }
              style={{ minHeight: 32, justifyContent: 'center', alignSelf: 'flex-start' }}
            >
              <T v="small" tone="muted">
                {r.combine === 'average'
                  ? 'Several marks: averaged (each mark counts the same)'
                  : 'Several marks: added up (bigger tests count more)'}
              </T>
            </Pressable>
          </View>
        ))}
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={() => setRows([...rows, { key: '', label: '', weight: '', combine: 'sum' }])}
        style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 }}
      >
        <Plus size={18} color={c.muted} />
        <T tone="muted">Add part</T>
      </Pressable>
      {problems.length ? (
        <>
          <Gap h={8} />
          {problems.map((p) => (
            <T key={p} v="small" tone="danger">
              {p}
            </T>
          ))}
        </>
      ) : null}
      <Gap h={24} />
      {course ? (
        course.gradingComponents?.length ? (
          <SmallButton
            title={`Use ${grading.name} rules instead`}
            onPress={() => {
              setCourseGrades(course.id, { gradingComponents: null });
              router.back();
            }}
          />
        ) : null
      ) : (
        <SmallButton
          title="Reset to AUCA (midterm 30, CAT 30, final 40)"
          onPress={() => {
            setName(AUCA_GRADING.name);
            setOutOf(numText(AUCA_GRADING.outOf));
            setRows(toRows(AUCA_GRADING.components));
          }}
        />
      )}
    </Screen>
  );
}
