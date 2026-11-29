import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import Swipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { router } from 'expo-router';
import { ChevronRight, Flag } from 'lucide-react-native';
import { DAY, MONTH_SHORT, WEEKDAY_SHORT, attendanceHistory, formatHHMM, notAttendedClassIds, summarizeAttendance, zonedParts, type AttendanceStatus, type ClassSession } from '@duely/shared';
import { Chip, CourseLabel, Empty, Gap, PillButton, Screen, SmallButton, T } from '@/components/ui';
import { TitleRow } from '@/components/ProfileButton';
import { markAttendance } from '@/features/actions';
import { openResearch } from '@/features/lecture/blocks';
import { useAttendance, useClassSessions, useCourses, useLectures } from '@/lib/db/queries';
import { syncNow } from '@/lib/sync/engine';
import { useTz } from '@/lib/store';
import { FONTS, useTheme } from '@/lib/theme';

const LOG_WINDOW = 14 * DAY;

/** Lectures: classes still to log, "relook later" points, then logged lectures (newest first). */
export default function Lectures() {
  const { c } = useTheme();
  const tz = useTz();
  const lectures = useLectures();
  const classes = useClassSessions();
  const attendance = useAttendance();
  const { active, byId } = useCourses();
  const [filter, setFilter] = useState<string | null>(null);
  const [showRelook, setShowRelook] = useState(false);
  const now = Date.now();

  const activeIds = useMemo(() => new Set(active.map((x) => x.id)), [active]);
  const mine = useMemo(() => lectures.filter((l) => activeIds.has(l.courseId) && (!filter || l.courseId === filter)), [lectures, activeIds, filter]);
  const toLog = useMemo(() => {
    const logged = new Set(lectures.map((l) => l.classSessionId).filter(Boolean));
    const skipped = notAttendedClassIds(attendance);
    return classes
      .filter((cs) => cs.end <= now && cs.end > now - LOG_WINDOW && activeIds.has(cs.courseId) && !logged.has(cs.id) && !skipped.has(cs.id) && (!filter || cs.courseId === filter))
      .sort((a, b) => b.start - a.start)
      .slice(0, 5);
  }, [classes, lectures, attendance, activeIds, filter, now]);
  const relook = useMemo(() => openResearch(mine), [mine]);
  const rate = useMemo(() => {
    const h = attendanceHistory({ classSessions: classes, lectures, marks: attendance, now, courseId: filter ?? undefined }).filter((e) => activeIds.has(e.courseId));
    return summarizeAttendance(h).rate;
  }, [classes, lectures, attendance, filter, activeIds, now]);

  const newLecture = (courseId?: string, classSessionId?: string) =>
    router.push({ pathname: '/lecture/[id]', params: { id: 'new', ...(courseId ? { courseId } : {}), ...(classSessionId ? { classSessionId } : {}) } });

  return (
    <Screen onRefresh={() => syncNow()}>
      <TitleRow>
        <T v="display">Lectures</T>
      </TitleRow>
      <Gap h={20} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }} style={{ marginHorizontal: -28 }}>
        <View style={{ width: 20 }} />
        <Chip label="All" selected={!filter} onPress={() => setFilter(null)} />
        {active.map((co) => (
          <Chip key={co.id} label={co.shortName} color={co.color} selected={filter === co.id} onPress={() => setFilter(filter === co.id ? null : co.id)} />
        ))}
        <View style={{ width: 20 }} />
      </ScrollView>
      <Gap h={24} />

      {toLog.length ? (
        <View style={{ marginBottom: 24 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
            <T v="small" tone="danger">
              To log
            </T>
            <T v="small" tone="faint">
              Swipe if you missed it
            </T>
          </View>
          {toLog.map((cs) => {
            const co = byId.get(cs.courseId);
            const p = zonedParts(cs.start, tz);
            const when = `${WEEKDAY_SHORT[p.weekday]} ${p.day} ${MONTH_SHORT[p.month - 1]} · ${formatHHMM(cs.start, tz)}`;
            return (
              <ToLogRow key={cs.id} cs={cs} label={`${co?.shortName ?? 'Class'}, ${when}`} onOpen={() => newLecture(cs.courseId, cs.id)}>
                {co ? <CourseLabel color={co.color} name={co.shortName} suffix={when} /> : null}
              </ToLogRow>
            );
          })}
        </View>
      ) : null}

      {relook.length ? (
        <View style={{ marginBottom: 24 }}>
          <Pressable accessibilityRole="button" onPress={() => setShowRelook(!showRelook)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}>
            <Flag size={16} color={c.suggestion} />
            <T v="item" style={{ flex: 1 }}>
              Relook later · {relook.length}
            </T>
            <T tone="faint">{showRelook ? '▾' : '›'}</T>
          </Pressable>
          {showRelook
            ? relook.slice(0, 30).map(({ lecture, block }) => (
                <Pressable
                  key={block.id}
                  accessibilityRole="button"
                  onPress={() => router.push(`/lecture/${lecture.id}`)}
                  style={{ paddingVertical: 10, paddingLeft: 24, gap: 2 }}
                >
                  <T v="body">{block.text}</T>
                  <T v="meta" tone="muted">
                    {byId.get(lecture.courseId)?.shortName} · {lecture.title || lecture.topics[0] || 'Lecture'}
                  </T>
                </Pressable>
              ))
            : null}
        </View>
      ) : null}

      {!mine.length && !toLog.length ? (
        <Empty title="No lectures yet" hint="After each class, jot the main topics. Duely reminds you." action={<PillButton title="Log a lecture" onPress={() => newLecture(filter ?? undefined)} />} />
      ) : (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Attendance${rate == null ? '' : `, ${rate}% attended`}`}
            onPress={() => router.push(`/attendance/${filter ?? 'all'}`)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44 }}
          >
            <T v="meta" tone="muted">
              Attendance{rate == null ? '' : ` · ${rate}%`}
            </T>
            <ChevronRight size={16} color={c.faint} />
          </Pressable>
          <SmallButton title="+ Lecture" onPress={() => newLecture(filter ?? undefined)} />
        </View>
      )}

      {mine.map((l) => {
        const co = byId.get(l.courseId);
        const p = zonedParts(l.at, tz);
        const research = l.blocks.filter((b) => b.type === 'research' && !b.done).length;
        return (
          <Pressable key={l.id} accessibilityRole="button" onPress={() => router.push(`/lecture/${l.id}`)} style={{ flexDirection: 'row', gap: 16, paddingVertical: 14 }}>
            <View style={{ width: 44, alignItems: 'flex-start' }}>
              <T style={{ fontFamily: FONTS.display, fontSize: 24, lineHeight: 28 }}>{p.day}</T>
              <T v="small" tone="muted">
                {MONTH_SHORT[p.month - 1]}
              </T>
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <T v="item" numberOfLines={1}>
                {l.title || l.topics[0] || 'Untitled lecture'}
              </T>
              {l.topics.length ? (
                <T v="meta" tone="muted" numberOfLines={2}>
                  {l.topics.join(' · ')}
                </T>
              ) : null}
              {co ? <CourseLabel color={co.color} name={co.shortName} suffix={research ? `${research} to relook` : undefined} /> : null}
            </View>
          </Pressable>
        );
      })}
    </Screen>
  );
}

/** A class still to log: tap to write it up, swipe to say it didn't happen for you. */
function ToLogRow({ cs, label, onOpen, children }: { cs: ClassSession; label: string; onOpen: () => void; children: React.ReactNode }) {
  const { c } = useTheme();
  const action = (status: Exclude<AttendanceStatus, 'attended'>, title: string, bg: string, fg: string) => (close: () => void) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}: ${label}`}
      onPress={() => {
        close();
        markAttendance(cs, status);
      }}
      style={{ width: 96, justifyContent: 'center', alignItems: 'center', backgroundColor: bg }}
    >
      <T v="small" color={fg}>
        {title}
      </T>
    </Pressable>
  );
  const missed = action('missed', 'Missed', c.primaryBg, c.primaryText);
  const cancelled = action('cancelled', 'Cancelled', c.surfaceButton, c.text);
  return (
    <Swipeable
      friction={2}
      rightThreshold={40}
      renderRightActions={(_p, _t, methods) => (
        <View style={{ flexDirection: 'row' }}>
          {cancelled(methods.close)}
          {missed(methods.close)}
        </View>
      )}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Log ${label}`}
        accessibilityHint="Swipe left to mark it missed or cancelled"
        accessibilityActions={[{ name: 'missed', label: 'Missed' }, { name: 'cancelled', label: 'Cancelled' }]}
        onAccessibilityAction={(e) => markAttendance(cs, e.nativeEvent.actionName as 'missed' | 'cancelled')}
        onPress={onOpen}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', minHeight: 56, gap: 12, backgroundColor: c.bg, opacity: pressed ? 0.6 : 1 })}
      >
        <View style={{ flex: 1 }}>{children}</View>
        <ChevronRight size={18} color={c.faint} />
      </Pressable>
    </Swipeable>
  );
}
