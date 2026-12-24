import React, { useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import { router } from 'expo-router';
import { TodayView } from '@/features/TodayView';
import { buildToday } from '@/features/today';
import { logMissed } from '@/features/actions';
import { buildTranscript, gradingOf, semesterProgress } from '@duely/shared';
import type { GradeProgress } from '@/features/GradeProgressCard';
import {
  useActiveSemester,
  useAllCourses,
  useAssignments,
  useClassSessions,
  useExams,
  useMarks,
  useMissedChecks,
  useSemesters,
  useSessions,
} from '@/lib/db/queries';
import { useApp, useSettings, useTz } from '@/lib/store';
import { syncNow } from '@/lib/sync/engine';

/** Home screen: Today. */
export default function Today() {
  const tz = useTz();
  const user = useApp((s) => s.user);
  const syncError = useApp((s) => s.syncError);
  const courses = useAllCourses();
  const classSessions = useClassSessions();
  const sessions = useSessions();
  const assignments = useAssignments();
  const exams = useExams();
  const missedChecks = useMissedChecks();
  const marks = useMarks();
  const semesters = useSemesters();
  const semester = useActiveSemester();
  const grading = gradingOf(useSettings());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const { items, classEnded } = useMemo(
    () =>
      buildToday({ now, tz, courses, classSessions, sessions, assignments, exams, missedChecks }),
    [now, tz, courses, classSessions, sessions, assignments, exams, missedChecks],
  );

  const grades = useMemo((): GradeProgress | null => {
    if (!semester) return null;
    const t = buildTranscript({
      semesters: semesters.filter((x) => x.id === semester.id),
      courses,
      marks,
      grading,
    });
    const sem = t.semesters[0];
    if (!sem) return null;
    const p = semesterProgress(sem, marks);
    if (p.average == null) return null;
    const byId = new Map(sem.rows.map((r) => [r.course.id, r.course]));
    return {
      semesterName: semester.name,
      average: p.average,
      outOf: grading.outOf,
      target: grading.target,
      covered: p.covered,
      marks: p.marks,
      courses: p.courses.map((x) => ({
        id: x.id,
        name: byId.get(x.id)!.shortName,
        color: byId.get(x.id)!.color,
        value: x.value,
      })),
    };
  }, [semester, semesters, courses, marks, grading]);

  return (
    <TodayView
      grades={grades}
      onGrades={() => router.push('/grades')}
      now={now}
      tz={tz}
      items={items}
      classEnded={classEnded}
      avatarUrl={user?.avatarUrl}
      initial={user?.name?.slice(0, 1)}
      status={
        syncError === 'offline'
          ? `Offline — changes are saved on this ${Platform.OS === 'web' ? 'device' : 'phone'}`
          : syncError
            ? 'Sync paused — pull to retry'
            : null
      }
      onRefresh={() => syncNow({ forceGoogle: true })}
      onOpen={(href) => router.push(href as never)}
      onAvatar={() => router.push('/courses')}
      onCalendar={() => router.push('/calendar')}
      onAdd={(courseId, classSessionId) =>
        router.push({ pathname: '/quick-add', params: { courseId, classSessionId } })
      }
      onNo={(courseId, classSessionId) => logMissed(courseId, 'none', classSessionId)}
    />
  );
}
