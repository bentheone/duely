import React, { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import {
  MONTH_SHORT,
  WEEKDAY_SHORT,
  attendanceHistory,
  formatHHMM,
  summarizeAttendance,
  zonedParts,
  type AttendanceEntry,
  type AttendanceStatus,
} from '@duely/shared';
import { Chip, CourseLabel, Empty, Gap, OptionList, Screen, Sheet, T } from '@/components/ui';
import { markAttendance } from '@/features/actions';
import { useAttendance, useClassSessions, useCourses, useLectures } from '@/lib/db/queries';
import { useTz } from '@/lib/store';
import { FONTS, useTheme } from '@/lib/theme';

const LABEL: Record<AttendanceStatus, string> = { attended: 'Attended', missed: 'Missed', cancelled: 'Cancelled' };
const STATUS_OPTIONS = (['attended', 'missed', 'cancelled'] as const).map((value) => ({ value, label: LABEL[value] }));

/** Attendance history: every past class counts as attended unless marked missed or cancelled. `id` = course id or "all". */
export default function AttendanceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { c } = useTheme();
  const tz = useTz();
  const { active, byId } = useCourses();
  const classSessions = useClassSessions();
  const lectures = useLectures();
  const marks = useAttendance();
  const [courseId, setCourseId] = useState<string | null>(id && id !== 'all' ? id : null);
  const [only, setOnly] = useState<AttendanceStatus | null>(null);
  const [editing, setEditing] = useState<AttendanceEntry | null>(null);

  const activeIds = useMemo(() => new Set(active.map((x) => x.id)), [active]);
  const history = useMemo(
    () =>
      attendanceHistory({ classSessions, lectures, marks, now: Date.now(), courseId: courseId ?? undefined }).filter(
        (e) => courseId || activeIds.has(e.courseId),
      ),
    [classSessions, lectures, marks, courseId, activeIds],
  );
  const sum = summarizeAttendance(history);
  const shown = only ? history.filter((e) => e.status === only) : history;
  const course = courseId ? byId.get(courseId) : null;

  return (
    <Screen back>
      <T v="display">Attendance</T>
      <Gap h={8} />
      <T tone="muted">{course ? course.shortName : 'All courses'}</T>
      <Gap h={20} />

      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 20 }}>
        <View>
          <T style={{ fontFamily: FONTS.display, fontSize: 40, lineHeight: 44 }}>{sum.rate == null ? '–' : `${sum.rate}%`}</T>
          <T v="small" tone="muted">
            attended
          </T>
        </View>
        <T v="meta" tone="muted" style={{ flex: 1, paddingBottom: 4 }}>
          {sum.attended} attended · {sum.missed} missed · {sum.cancelled} cancelled
        </T>
      </View>
      <Gap h={20} />

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Chip label="All" selected={!courseId} onPress={() => setCourseId(null)} />
        {active.map((co) => (
          <Chip key={co.id} label={co.shortName} color={co.color} selected={courseId === co.id} onPress={() => setCourseId(courseId === co.id ? null : co.id)} />
        ))}
      </View>
      <Gap h={8} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {STATUS_OPTIONS.map((o) => (
          <Chip key={o.value} label={o.label} selected={only === o.value} onPress={() => setOnly(only === o.value ? null : o.value)} />
        ))}
      </View>
      <Gap h={16} />

      {!shown.length ? (
        <Empty title="No classes yet" hint="Classes show up here once they have ended. Unmarked classes count as attended." />
      ) : (
        shown.map((e) => {
          const co = byId.get(e.courseId);
          const p = zonedParts(e.start, tz);
          const when = `${WEEKDAY_SHORT[p.weekday]} ${p.day} ${MONTH_SHORT[p.month - 1]} · ${formatHHMM(e.start, tz)}`;
          const tone = e.status === 'missed' ? 'danger' : e.status === 'cancelled' ? 'faint' : 'muted';
          return (
            <Pressable
              key={e.classSessionId}
              accessibilityRole="button"
              accessibilityLabel={`${co?.shortName ?? 'Class'}, ${when}, ${LABEL[e.status]}`}
              accessibilityHint="Change attendance"
              onPress={() => setEditing(e)}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, opacity: pressed ? 0.6 : 1 })}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <T v="item" style={{ fontSize: 16 }}>
                  {when}
                </T>
                {co && !courseId ? <CourseLabel color={co.color} name={co.shortName} suffix={e.lectureId ? 'logged' : undefined} /> : null}
                {courseId && e.lectureId ? (
                  <T v="small" tone="muted">
                    Lecture logged
                  </T>
                ) : null}
              </View>
              <T v="meta" tone={tone}>
                {LABEL[e.status]}
              </T>
              <ChevronRight size={16} color={c.faint} />
            </Pressable>
          );
        })
      )}

      <Sheet visible={!!editing} onClose={() => setEditing(null)} title="This class was">
        {editing ? (
          <>
            <OptionList
              options={STATUS_OPTIONS}
              value={editing.status}
              onSelect={(v) => {
                markAttendance({ id: editing.classSessionId, courseId: editing.courseId, start: editing.start }, v);
                setEditing(null);
              }}
            />
            {editing.lectureId ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  const lectureId = editing.lectureId!;
                  setEditing(null);
                  router.push(`/lecture/${lectureId}`);
                }}
                style={{ minHeight: 52, justifyContent: 'center' }}
              >
                <T v="item" style={{ fontSize: 16 }}>
                  Open lecture notes
                </T>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </Sheet>
    </Screen>
  );
}
