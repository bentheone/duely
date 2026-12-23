import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import {
  DAY,
  EXAM_TYPE_LABELS,
  HOUR,
  MINUTE,
  MONTH_LONG,
  WEEKDAY_SHORT,
  formatHHMM,
  isAssignmentOpen,
  parseHHMM,
  startOfZonedDay,
  tint,
  zonedDayAt,
  zonedParts,
} from '@duely/shared';
import { IconButton, OptionList, Sheet, SmallButton, T } from '@/components/ui';
import { addManualSession } from '@/features/actions';
import { mondayOf } from '@/features/WeekStrip';
import {
  useAssignments,
  useClassSessions,
  useCourses,
  useExams,
  useSessions,
} from '@/lib/db/queries';
import { save } from '@/lib/db/repo';
import { useSettings, useTz } from '@/lib/store';
import { SPACE, useTheme } from '@/lib/theme';

const HOUR_PX = 48;
const SNAP = 15; // minutes
const TIME_COL = 52;

interface Block {
  key: string;
  start: number;
  end: number;
  title: string;
  sub?: string;
  kind: 'class' | 'session' | 'meeting' | 'exam';
  color?: string;
  sessionId?: string;
  href?: string;
}

type Drag =
  | { mode: 'create'; day: number; from: number; to: number }
  | {
      mode: 'move';
      id: string;
      day: number;
      start: number;
      dur: number;
      grab: number;
      moved: boolean;
      href?: string;
      x0: number;
      y0: number;
    };

/**
 * Big-screen Calendar: the whole week, with your timetable, study sessions, group meetings and
 * exams. Drag on an empty spot to plan study time, then pick what it's for; drag a study session to
 * move it (Google Calendar follows on the next sync).
 */
export function WeekPlanner() {
  const { c, scheme, course: courseColor } = useTheme();
  const tz = useTz();
  const settings = useSettings();
  const classes = useClassSessions();
  const sessions = useSessions();
  const assignments = useAssignments();
  const exams = useExams();
  const { byId, active } = useCourses();
  const now = Date.now();
  const today = startOfZonedDay(now, tz);
  const [weekStart, setWeekStart] = useState(() => mondayOf(today, tz));
  const [drag, setDrag] = useState<Drag | null>(null);
  const [pending, setPending] = useState<{ start: number; end: number } | null>(null);
  const cols = useRef<(HTMLElement | null)[]>([]);

  const firstHour = Math.min(parseHHMM(settings.workHours.start).h, 23);
  const lastHour = Math.max(
    firstHour + 1,
    Math.min(
      24,
      parseHHMM(settings.workHours.end).h + (parseHHMM(settings.workHours.end).m ? 1 : 0),
    ),
  );
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => startOfZonedDay(weekStart + i * DAY + 12 * HOUR, tz)),
    [weekStart, tz],
  );
  const at = (day: number, minutes: number) =>
    zonedDayAt(days[day]!, tz, 0, '00:00') + minutes * MINUTE;
  const minutesOf = (t: number, day: number) =>
    (t - zonedDayAt(days[day]!, tz, 0, '00:00')) / MINUTE;

  const activeIds = useMemo(() => new Set(active.map((x) => x.id)), [active]);
  const blocksByDay = useMemo(() => {
    const out: Block[][] = days.map(() => []);
    const put = (b: Block) => {
      days.forEach((d, i) => {
        const end = d + DAY;
        if (b.end > d && b.start < end) out[i]!.push(b);
      });
    };
    for (const cs of classes)
      if (activeIds.has(cs.courseId)) {
        const co = byId.get(cs.courseId);
        put({
          key: cs.id,
          start: cs.start,
          end: cs.end,
          title: co?.shortName ?? 'Class',
          sub: cs.room ?? co?.room ?? undefined,
          kind: 'class',
          color: co?.color,
        });
      }
    for (const s of sessions)
      if (s.status === 'confirmed' || s.status === 'done') {
        const a = s.assignmentId ? assignments.find((x) => x.id === s.assignmentId) : undefined;
        const ex = s.examId ? exams.find((x) => x.id === s.examId) : undefined;
        const co = byId.get(a?.courseId ?? ex?.courseId ?? '');
        put({
          key: s.id,
          start: s.start,
          end: s.end,
          title: s.title,
          sub: co?.shortName,
          kind: 'session',
          color: co?.color,
          sessionId: s.id,
          href: a ? `/assignment/${a.id}` : ex ? `/exam/${ex.id}` : undefined,
        });
      }
    for (const a of assignments)
      for (const m of a.group?.meetings ?? [])
        put({
          key: `${a.id}-${m.at}`,
          start: m.at,
          end: m.at + HOUR,
          title: 'Group meeting',
          sub: a.title,
          kind: 'meeting',
          color: byId.get(a.courseId)?.color,
          href: `/assignment/${a.id}`,
        });
    for (const e of exams)
      if (activeIds.has(e.courseId)) {
        const co = byId.get(e.courseId);
        put({
          key: e.id,
          start: e.startsAt,
          end: e.startsAt + (e.durationMin ?? 120) * MINUTE,
          title: `${co?.shortName ?? ''} ${EXAM_TYPE_LABELS[e.type]}`.trim(),
          sub: e.room ?? undefined,
          kind: 'exam',
          color: co?.color,
          href: `/exam/${e.id}`,
        });
      }
    return out.map((l) => l.sort((x, y) => x.start - y.start));
  }, [days, classes, sessions, assignments, exams, byId, activeIds]);

  const dueByDay = useMemo(
    () =>
      days.map((d) =>
        assignments.filter(
          (a) =>
            a.dueAt != null &&
            a.dueAt >= d &&
            a.dueAt < d + DAY &&
            activeIds.has(a.courseId) &&
            isAssignmentOpen(a),
        ),
      ),
    [days, assignments, activeIds],
  );

  // What a new study session can be for: open assignments, then upcoming exams.
  const targets = useMemo(() => {
    const as = assignments
      .filter((a) => activeIds.has(a.courseId) && isAssignmentOpen(a))
      .sort((x, y) => (x.dueAt ?? Infinity) - (y.dueAt ?? Infinity))
      .map((a) => ({
        value: `a:${a.id}`,
        label: a.title,
        color: byId.get(a.courseId)?.color,
        hint: byId.get(a.courseId)?.shortName,
      }));
    const es = exams
      .filter((e) => activeIds.has(e.courseId) && e.startsAt > now)
      .sort((x, y) => x.startsAt - y.startsAt)
      .map((e) => ({
        value: `e:${e.id}`,
        label: `Study for ${EXAM_TYPE_LABELS[e.type].toLowerCase()}`,
        color: byId.get(e.courseId)?.color,
        hint: byId.get(e.courseId)?.shortName,
      }));
    return [...as, ...es];
  }, [assignments, exams, activeIds, byId, now]);

  // ---- dragging (web pointer events; listeners live on window while a drag is on) ----
  const minuteAt = (clientY: number, day: number) => {
    const rect = cols.current[day]?.getBoundingClientRect();
    if (!rect) return firstHour * 60;
    const m = firstHour * 60 + ((clientY - rect.top) / HOUR_PX) * 60;
    return Math.max(firstHour * 60, Math.min(lastHour * 60, Math.round(m / SNAP) * SNAP));
  };
  const dayAt = (clientX: number, fallback: number) => {
    const i = cols.current.findIndex((el) => {
      const r = el?.getBoundingClientRect();
      return r ? clientX >= r.left && clientX < r.right : false;
    });
    return i >= 0 ? i : fallback;
  };

  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (d.mode === 'create') {
        setDrag({ ...d, to: minuteAt(e.clientY, d.day) });
      } else {
        const moved = d.moved || Math.abs(e.clientX - d.x0) + Math.abs(e.clientY - d.y0) > 4;
        const day = dayAt(e.clientX, d.day);
        const start = Math.max(
          firstHour * 60,
          Math.min(lastHour * 60 - d.dur, minuteAt(e.clientY, day) - d.grab),
        );
        setDrag({ ...d, day, start: Math.round(start / SNAP) * SNAP, moved });
      }
    };
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      if (d.mode === 'create') {
        const a = Math.min(d.from, d.to);
        const b = Math.max(d.from, d.to, a + 30);
        setPending({ start: at(d.day, a), end: at(d.day, b) });
      } else if (d.moved) {
        save('sessions', { id: d.id, start: at(d.day, d.start), end: at(d.day, d.start + d.dur) });
      } else if (d.href) {
        router.push(d.href as never);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    // A drag keeps its own listeners until it ends.
  }, [drag?.mode]);

  const choose = (v: string) => {
    if (!pending) return;
    const minutes = Math.round((pending.end - pending.start) / MINUTE);
    const [kind, id] = v.split(':') as ['a' | 'e', string];
    if (kind === 'a') {
      const a = assignments.find((x) => x.id === id);
      addManualSession({
        assignmentId: id,
        title: a?.title ?? 'Work',
        start: pending.start,
        minutes,
      });
    } else {
      const e = exams.find((x) => x.id === id);
      const co = byId.get(e?.courseId ?? '');
      addManualSession({
        examId: id,
        title: `${co?.shortName ?? ''} ${e ? EXAM_TYPE_LABELS[e.type] : 'exam'} study`.trim(),
        start: pending.start,
        minutes,
      });
    }
    setPending(null);
  };

  const hours = Array.from({ length: lastHour - firstHour + 1 }, (_, i) => firstHour + i);
  const gridH = (lastHour - firstHour) * HOUR_PX;
  const ws = zonedParts(weekStart, tz);
  const we = zonedParts(days[6]!, tz);
  const title =
    ws.month === we.month
      ? MONTH_LONG[ws.month - 1]
      : `${MONTH_LONG[ws.month - 1]!.slice(0, 3)} – ${MONTH_LONG[we.month - 1]!.slice(0, 3)}`;
  const thisWeek = weekStart === mondayOf(today, tz);
  const y = (minutes: number) => ((minutes - firstHour * 60) / 60) * HOUR_PX;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingHorizontal: 40, paddingTop: 40 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 6 }}>
        <T v="display" style={{ flex: 1 }}>
          {title}
        </T>
        {!thisWeek ? (
          <SmallButton title="This week" onPress={() => setWeekStart(mondayOf(today, tz))} />
        ) : null}
        <IconButton
          label="Previous week"
          onPress={() => setWeekStart(mondayOf(weekStart - 3 * DAY, tz))}
        >
          <ChevronLeft size={20} color={c.text} />
        </IconButton>
        <IconButton
          label="Next week"
          onPress={() => setWeekStart(mondayOf(weekStart + 10 * DAY, tz))}
        >
          <ChevronRight size={20} color={c.text} />
        </IconButton>
      </View>
      <T v="meta" tone="muted">
        Drag on an empty spot to plan study time. Drag a study session to move it.
      </T>

      {/* Day headers with what's due that day */}
      <View style={{ flexDirection: 'row', marginTop: 20, paddingLeft: TIME_COL }}>
        {days.map((d, i) => {
          const p = zonedParts(d, tz);
          const isToday = d === today;
          return (
            <View key={d} style={{ flex: 1, paddingHorizontal: 6, minHeight: 64 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <T v="small" tone="muted">
                  {WEEKDAY_SHORT[p.weekday]}
                </T>
                <View
                  style={{
                    minWidth: 28,
                    height: 28,
                    borderRadius: 14,
                    paddingHorizontal: 6,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: isToday ? c.primaryBg : 'transparent',
                  }}
                >
                  <T v="item" color={isToday ? c.primaryText : c.text}>
                    {p.day}
                  </T>
                </View>
              </View>
              {dueByDay[i]!.slice(0, 2).map((a) => (
                <Pressable
                  key={a.id}
                  onPress={() => router.push(`/assignment/${a.id}`)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}
                >
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: courseColor(byId.get(a.courseId)?.color ?? c.muted),
                    }}
                  />
                  <T
                    v="small"
                    tone={a.dueAt! < now ? 'danger' : 'muted'}
                    numberOfLines={1}
                    style={{ flex: 1 }}
                  >
                    {a.title}
                  </T>
                </Pressable>
              ))}
              {dueByDay[i]!.length > 2 ? (
                <T v="small" tone="faint">
                  +{dueByDay[i]!.length - 2} more due
                </T>
              ) : null}
            </View>
          );
        })}
      </View>

      {/* Grid */}
      <View style={{ flex: 1, overflow: 'scroll' as never, marginTop: 8, paddingBottom: 24 }}>
        <View style={{ flexDirection: 'row', height: gridH + 16, marginTop: 10 }}>
          <View style={{ width: TIME_COL }}>
            {hours.map((h, i) => (
              <T
                key={h}
                v="small"
                tone="faint"
                style={{ position: 'absolute', top: i * HOUR_PX - 8 }}
              >
                {String(h).padStart(2, '0')}:00
              </T>
            ))}
          </View>
          {days.map((d, i) => (
            <View
              key={d}
              ref={(el) => {
                cols.current[i] = el as unknown as HTMLElement | null;
              }}
              onPointerDown={(e) => {
                if (e.nativeEvent.button !== 0) return;
                e.preventDefault();
                const m = minuteAt(e.nativeEvent.clientY, i);
                setDrag({ mode: 'create', day: i, from: m, to: m + 30 });
              }}
              style={
                {
                  flex: 1,
                  height: gridH,
                  borderLeftWidth: 1,
                  borderLeftColor: c.border,
                  backgroundColor:
                    d === today
                      ? tint(c.text, c.bg, scheme === 'dark' ? 0.04 : 0.02)
                      : 'transparent',
                  cursor: 'crosshair',
                } as never
              }
            >
              {hours.map((h, hi) => (
                <View
                  key={h}
                  pointerEvents="none"
                  style={{
                    position: 'absolute',
                    top: hi * HOUR_PX,
                    left: 0,
                    right: 0,
                    height: 1,
                    backgroundColor: c.border,
                  }}
                />
              ))}
              {d === today && now >= at(i, firstHour * 60) && now <= at(i, lastHour * 60) ? (
                <View
                  pointerEvents="none"
                  style={{
                    position: 'absolute',
                    top: y(minutesOf(now, i)),
                    left: 0,
                    right: 0,
                    height: 2,
                    backgroundColor: c.danger,
                  }}
                />
              ) : null}
              {blocksByDay[i]!.map((b) => {
                const movingThis = drag?.mode === 'move' && drag.id === b.sessionId;
                if (movingThis) return null;
                const s = Math.max(firstHour * 60, minutesOf(Math.max(b.start, d), i));
                const en = Math.min(lastHour * 60, minutesOf(Math.min(b.end, d + DAY), i));
                if (en <= firstHour * 60 || s >= lastHour * 60) return null;
                const color = b.color ? courseColor(b.color) : c.muted;
                const bg =
                  b.kind === 'class'
                    ? tint(color, c.bg, scheme === 'dark' ? 0.25 : 0.14)
                    : b.kind === 'exam'
                      ? tint(c.danger, c.bg, 0.12)
                      : b.kind === 'meeting'
                        ? c.surface
                        : tint(color, c.bg, 0.08);
                const height = Math.max(22, y(en) - y(s) - 2);
                return (
                  <View
                    key={b.key}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      if (e.nativeEvent.button !== 0) return;
                      if (!b.sessionId) {
                        if (b.href) router.push(b.href as never);
                        return;
                      }
                      e.preventDefault();
                      const start = minutesOf(b.start, i);
                      setDrag({
                        mode: 'move',
                        id: b.sessionId,
                        day: i,
                        start,
                        dur: Math.round((b.end - b.start) / MINUTE),
                        grab: minuteAt(e.nativeEvent.clientY, i) - start,
                        moved: false,
                        href: b.href,
                        x0: e.nativeEvent.clientX,
                        y0: e.nativeEvent.clientY,
                      });
                    }}
                    style={
                      {
                        position: 'absolute',
                        top: y(s) + 1,
                        height,
                        left: 3,
                        right: 3,
                        borderRadius: SPACE.radiusButton - 4,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        backgroundColor: bg,
                        borderLeftWidth: 3,
                        borderLeftColor: b.kind === 'exam' ? c.danger : color,
                        overflow: 'hidden',
                        cursor: b.sessionId ? 'grab' : b.href ? 'pointer' : 'default',
                      } as never
                    }
                  >
                    <T v="small" numberOfLines={1}>
                      {b.title}
                    </T>
                    {height > 40 ? (
                      <T v="small" tone="muted" numberOfLines={1}>
                        {formatHHMM(b.start, tz)}–{formatHHMM(b.end, tz)}
                        {b.sub ? ` · ${b.sub}` : ''}
                      </T>
                    ) : null}
                  </View>
                );
              })}
              {/* Live preview while dragging */}
              {drag && drag.day === i ? (
                <View
                  pointerEvents="none"
                  style={{
                    position: 'absolute',
                    top: y(drag.mode === 'create' ? Math.min(drag.from, drag.to) : drag.start) + 1,
                    height: Math.max(
                      22,
                      ((drag.mode === 'create'
                        ? Math.max(Math.abs(drag.to - drag.from), 30)
                        : drag.dur) /
                        60) *
                        HOUR_PX -
                        2,
                    ),
                    left: 3,
                    right: 3,
                    borderRadius: SPACE.radiusButton - 4,
                    borderWidth: 1.5,
                    borderStyle: 'dashed',
                    borderColor: c.suggestion,
                    backgroundColor: c.suggestionBg,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                  }}
                >
                  <T v="small" color={c.suggestion}>
                    {drag.mode === 'create'
                      ? `${formatHHMM(at(i, Math.min(drag.from, drag.to)), tz)}–${formatHHMM(at(i, Math.max(drag.from, drag.to, Math.min(drag.from, drag.to) + 30)), tz)}`
                      : `${formatHHMM(at(i, drag.start), tz)}–${formatHHMM(at(i, drag.start + drag.dur), tz)}`}
                  </T>
                </View>
              ) : null}
            </View>
          ))}
        </View>
      </View>

      <Sheet
        visible={!!pending}
        onClose={() => setPending(null)}
        title={
          pending
            ? `Study ${formatHHMM(pending.start, tz)}–${formatHHMM(pending.end, tz)}`
            : undefined
        }
      >
        {targets.length ? (
          <OptionList options={targets} onSelect={choose} />
        ) : (
          <T tone="muted">Add an assignment or an exam first, then plan time for it here.</T>
        )}
      </Sheet>
    </View>
  );
}
