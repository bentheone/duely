import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import {
  EXAM_TYPE_LABELS,
  MONTH_SHORT,
  WEEKDAY_SHORT,
  formatHHMM,
  zonedParts,
  type CalendarDecision,
  type CalendarScanItem,
  type CalendarScanResult,
  type Exam,
  type ScanKind,
} from '@duely/shared';
import { Chip, Empty, Gap, PillButton, Screen, T } from '@/components/ui';
import { createAssignment, createExam } from '@/features/actions';
import { api } from '@/lib/api';
import { useCourses } from '@/lib/db/queries';
import { save } from '@/lib/db/repo';
import { syncNow } from '@/lib/sync/engine';
import { useApp, useTz } from '@/lib/store';
import { useTheme } from '@/lib/theme';

const KINDS: { value: ScanKind; label: string }[] = [
  { value: 'exam', label: 'Exam' },
  { value: 'study', label: 'Study time' },
  { value: 'assignment', label: 'Assignment' },
  { value: 'class', label: 'Class' },
  { value: 'ignore', label: 'Skip' },
];
const EXAM_TYPES = Object.entries(EXAM_TYPE_LABELS) as [Exam['type'], string][];
/** Study time can stand alone; the rest belong to a course. */
const needsCourse = (k: ScanKind) => k === 'exam' || k === 'assignment' || k === 'class';

interface Choice {
  as: ScanKind;
  courseId: string | null;
  examType: Exam['type'];
}

/** Adds what the user confirmed. Classes only need the saved decision: the next calendar sync picks them up. */
function importItem(it: CalendarScanItem, ch: Choice) {
  const first = it.occurrences[0]!;
  const minutes = Math.max(1, Math.round((first.end - first.start) / 60_000));
  if (ch.as === 'exam' && ch.courseId) {
    createExam({ courseId: ch.courseId, type: ch.examType, startsAt: first.start, durationMin: minutes, room: it.location?.slice(0, 60) || null, notes: it.title });
  } else if (ch.as === 'assignment' && ch.courseId) {
    createAssignment({ courseId: ch.courseId, title: it.title.slice(0, 300), dueAt: first.start });
  } else if (ch.as === 'study') {
    for (const o of it.occurrences) {
      save('sessions', {
        kind: 'study',
        assignmentId: null,
        examId: null,
        title: it.title.slice(0, 300),
        start: o.start,
        end: o.end,
        status: 'confirmed',
        googleEventId: o.eventId,
        // Events in other calendars stay theirs; Duely doesn't copy or edit them.
        sourceCalendarId: it.fromDuelyCalendar ? null : it.calendarId,
      });
    }
  }
}

/** Settings → "Find events in Google Calendar": confirm what each new event is before it's added. */
export default function CalendarScan() {
  const { c } = useTheme();
  const tz = useTz();
  const online = useApp((s) => s.online);
  const { active } = useCourses();
  const [items, setItems] = useState<CalendarScanItem[] | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const scan = useCallback(async () => {
    setError(null);
    setItems(null);
    try {
      const r = await api<CalendarScanResult>('/integrations/google/scan', { method: 'POST', body: {} });
      setItems(r.items);
      setChoices(Object.fromEntries(r.items.map((it) => [it.key, { as: it.guess, courseId: it.courseId, examType: it.examType ?? 'other' }])));
    } catch (e) {
      setError((e as Error).message || 'Could not reach Google Calendar.');
    }
  }, []);

  useEffect(() => {
    void scan();
  }, [scan]);

  const set = (key: string, p: Partial<Choice>) => setChoices((cur) => ({ ...cur, [key]: { ...cur[key]!, ...p } }));
  const ready = (items ?? []).filter((it) => {
    const ch = choices[it.key];
    return ch && (!needsCourse(ch.as) || ch.courseId);
  });
  const adding = ready.filter((it) => choices[it.key]!.as !== 'ignore').length;

  async function confirm() {
    if (!ready.length) return;
    setBusy(true);
    try {
      const decisions: CalendarDecision[] = ready.map((it) => ({ key: it.key, as: choices[it.key]!.as, courseId: choices[it.key]!.courseId }));
      // Save the answers first, so nothing is added twice if this fails halfway.
      await api('/integrations/google/scan/decisions', { method: 'PUT', body: { decisions } });
      for (const it of ready) importItem(it, choices[it.key]!);
      void syncNow({ forceGoogle: true });
      const left = (items ?? []).filter((it) => !ready.includes(it));
      if (left.length) {
        setItems(left);
        Alert.alert('Saved', 'Pick a course for the events that are left, or skip them.');
      } else router.back();
    } catch (e) {
      Alert.alert('Not saved', (e as Error).message || 'Try again when you are online.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen
      back
      footer={items?.length ? <PillButton title={adding ? `Add ${adding}` : 'Done'} onPress={() => void confirm()} disabled={!ready.length || busy} loading={busy} /> : undefined}
    >
      <T v="display">Calendar events</T>
      <Gap h={8} />
      <T tone="muted">New events in your Duely and class calendars, next 4 months. Choose what each one is.</T>
      <Gap h={24} />

      {error ? (
        <Empty title="Couldn’t check your calendars" hint={online ? error : 'You are offline.'} action={<PillButton title="Try again" onPress={() => void scan()} />} />
      ) : items == null ? (
        <View style={{ paddingVertical: 48, alignItems: 'flex-start', gap: 12 }}>
          <ActivityIndicator color={c.text} />
          <T tone="muted">Checking Google Calendar…</T>
        </View>
      ) : !items.length ? (
        <Empty title="Nothing new" hint="Exams, study time and classes you add to Google Calendar show up here." action={<PillButton title="Check again" kind="secondary" onPress={() => void scan()} />} />
      ) : (
        items.map((it) => {
          const ch = choices[it.key]!;
          const first = it.occurrences[0]!;
          const p = zonedParts(first.start, tz);
          const more = it.occurrences.length > 1 ? ` · ${it.occurrences.length} times` : '';
          return (
            <View key={it.key} style={{ paddingVertical: 16, gap: 10, borderBottomWidth: 1, borderBottomColor: c.border }}>
              <View style={{ gap: 2 }}>
                <T v="item">{it.title}</T>
                <T v="meta" tone="muted">
                  {WEEKDAY_SHORT[p.weekday]} {p.day} {MONTH_SHORT[p.month - 1]} · {formatHHMM(first.start, tz)}
                  {more} · {it.calendarName}
                </T>
              </View>
              <ChipRow>
                {KINDS.map((k) => (
                  <Chip key={k.value} label={k.label} selected={ch.as === k.value} onPress={() => set(it.key, { as: k.value })} />
                ))}
              </ChipRow>
              {ch.as === 'exam' ? (
                <ChipRow>
                  {EXAM_TYPES.map(([v, label]) => (
                    <Chip key={v} label={label} selected={ch.examType === v} onPress={() => set(it.key, { examType: v })} />
                  ))}
                </ChipRow>
              ) : null}
              {ch.as !== 'ignore' ? (
                <ChipRow>
                  {active.map((co) => (
                    <Chip
                      key={co.id}
                      label={co.shortName}
                      color={co.color}
                      selected={ch.courseId === co.id}
                      onPress={() => set(it.key, { courseId: ch.courseId === co.id && !needsCourse(ch.as) ? null : co.id })}
                    />
                  ))}
                </ChipRow>
              ) : null}
              {needsCourse(ch.as) && !ch.courseId ? (
                <T v="small" tone="danger">
                  Pick a course
                </T>
              ) : null}
            </View>
          );
        })
      )}
    </Screen>
  );
}

function ChipRow({ children }: { children: React.ReactNode }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingRight: 28 }} style={{ marginRight: -28 }}>
      {children}
    </ScrollView>
  );
}
