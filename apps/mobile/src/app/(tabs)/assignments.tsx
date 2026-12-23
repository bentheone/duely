import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { DAY, isAssignmentOpen, startOfZonedDay } from '@duely/shared';
import { Chip, Empty, Gap, PillButton, Screen, T } from '@/components/ui';
import { AssignmentRow } from '@/components/rows';
import { TitleRow } from '@/components/ProfileButton';
import { HeaderSwitch } from '@/components/HeaderSwitch';
import { ExamsList } from '@/features/ExamsList';
import { useAssignments, useCourses } from '@/lib/db/queries';
import { useTz } from '@/lib/store';
import { useWide } from '@/lib/layout';
import { AssignmentDetail } from '@/features/AssignmentDetail';
import { useTheme } from '@/lib/theme';
import { syncNow } from '@/lib/sync/engine';

/** §11.3 #5: course chips by short name; Overdue / This week / Later. */
export default function Assignments() {
  const { view } = useLocalSearchParams<{ view?: string }>();
  const [tab, setTab] = useState<'assignments' | 'exams'>(
    view === 'exams' ? 'exams' : 'assignments',
  );
  useEffect(() => {
    if (view === 'exams' || view === 'assignments') setTab(view);
  }, [view]);
  const tz = useTz();
  const all = useAssignments();
  const { active, byId } = useCourses();
  const [filter, setFilter] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const now = Date.now();

  const groups = useMemo(() => {
    const activeIds = new Set(active.map((c) => c.id));
    const list = all.filter((a) => activeIds.has(a.courseId) && (!filter || a.courseId === filter));
    const weekEnd = startOfZonedDay(now, tz) + 7 * DAY;
    const open = list.filter(isAssignmentOpen);
    return {
      overdue: open.filter((a) => a.dueAt != null && a.dueAt < now),
      week: open.filter((a) => a.dueAt != null && a.dueAt >= now && a.dueAt < weekEnd),
      later: open.filter((a) => a.dueAt == null || a.dueAt >= weekEnd),
      done: list.filter((a) => !isAssignmentOpen(a)).sort((a, b) => b.updatedAt - a.updatedAt),
    };
  }, [all, active, filter, now, tz]);

  const section = (title: string, items: typeof all, danger?: boolean) =>
    items.length ? (
      <View style={{ marginBottom: 20 }}>
        <T v="small" tone={danger ? 'danger' : 'muted'} style={{ marginBottom: 2 }}>
          {title}
        </T>
        {items.map((a) => (
          <AssignmentRow
            key={a.id}
            a={a}
            course={byId.get(a.courseId)}
            now={now}
            tz={tz}
            {...rowProps(a.id)}
          />
        ))}
      </View>
    ) : null;

  const empty = !groups.overdue.length && !groups.week.length && !groups.later.length;

  // Big screens: list on the left, the selected assignment on the right (first open one by default).
  const wide = useWide();
  const { c } = useTheme();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const firstOpen = groups.overdue[0] ?? groups.week[0] ?? groups.later[0] ?? null;
  const shownId =
    selectedId && all.some((a) => a.id === selectedId && !a.deletedAt)
      ? selectedId
      : (firstOpen?.id ?? null);
  const split = wide && tab === 'assignments';
  const rowProps = (id: string) =>
    split ? { onPress: () => setSelectedId(id), selected: id === shownId } : {};

  const list = (
    <Screen onRefresh={() => syncNow({ forceGoogle: true })} padX={split ? 32 : undefined}>
      <TitleRow>
        <HeaderSwitch
          options={[
            { value: 'assignments', label: 'Assignments' },
            { value: 'exams', label: 'Exams' },
          ]}
          value={tab}
          onChange={setTab}
        />
      </TitleRow>
      <Gap h={20} />
      {tab === 'exams' ? (
        <ExamsList />
      ) : (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8 }}
            style={{ marginHorizontal: -28 }}
            contentInset={{ left: 28 }}
          >
            <View style={{ width: 20 }} />
            <Chip label="All" selected={!filter} onPress={() => setFilter(null)} />
            {active.map((c) => (
              <Chip
                key={c.id}
                label={c.shortName}
                color={c.color}
                selected={filter === c.id}
                onPress={() => setFilter(filter === c.id ? null : c.id)}
              />
            ))}
            <View style={{ width: 20 }} />
          </ScrollView>
          <Gap h={24} />
          {empty ? (
            <Empty
              title="Nothing due"
              hint="Add one with +"
              action={
                <PillButton title="Add assignment" onPress={() => router.push('/quick-add')} />
              }
            />
          ) : null}
          {section('Overdue', groups.overdue, true)}
          {section('This week', groups.week)}
          {section('Later', groups.later)}
          {groups.done.length ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowDone(!showDone)}
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <T v="small" tone="faint">
                Done · {groups.done.length} {showDone ? '▾' : '›'}
              </T>
            </Pressable>
          ) : null}
          {showDone
            ? groups.done.map((a) => (
                <AssignmentRow
                  key={a.id}
                  a={a}
                  course={byId.get(a.courseId)}
                  now={now}
                  tz={tz}
                  {...rowProps(a.id)}
                />
              ))
            : null}
        </>
      )}
    </Screen>
  );

  if (!split) return list;
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <View style={{ width: 440, borderRightWidth: 1, borderRightColor: c.border }}>{list}</View>
      <View style={{ flex: 1 }}>
        {shownId ? (
          <AssignmentDetail
            key={shownId}
            id={shownId}
            embedded
            onClosed={() => setSelectedId(null)}
          />
        ) : (
          <Screen>
            <Empty title="Nothing selected" hint="Pick an assignment on the left." />
          </Screen>
        )}
      </View>
    </View>
  );
}
