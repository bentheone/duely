// Preview builds only (EXPO_PUBLIC_DUELY_DEMO=1): fills the local database with sample data and a
// signed-in local user, so web and desktop layouts can be checked without a Google account.
// Normal builds never set the flag, and nothing here talks to the API.
import { DEFAULT_SETTINGS, startOfZonedDay } from '@duely/shared';
import {
  saveMark,
  setCourseGrades,
  upsertCourse,
  createAssignment,
  createExam,
  ensureSemester,
  addSubtask,
  seedOwnerCourses,
  createSemester,
} from '@/features/actions';
import { applyRemote, getMeta, save, setMeta, setMetaJson } from './db/repo';
import { addManualSession } from '@/features/actions';
import { mondayOf } from '@/features/WeekStrip';
import { setTokens } from './api';
import { useApp } from './store';

export const DEMO = process.env.EXPO_PUBLIC_DUELY_DEMO === '1';
const DAY = 24 * 60 * 60 * 1000;

export async function seedDemo(): Promise<void> {
  if (!DEMO || getMeta('demoSeeded') === '1') return;
  const now = Date.now();
  const user = {
    id: 'demo-user',
    googleSub: 'demo',
    email: 'demo@duely.local',
    name: 'Demo student',
    avatarUrl: null,
    timezone: 'Africa/Kigali',
    settings: structuredClone(DEFAULT_SETTINGS),
    activeSemesterId: null,
  };
  setMetaJson('user', user);
  setMeta('userId', user.id);
  setMeta('onboarded', '1');
  await setTokens({
    accessToken: 'demo',
    refreshToken: 'demo-refresh-token',
    accessExpiresAt: now + 365 * DAY,
  });
  useApp.getState().hydrate(true);
  const today = new Date(now).toISOString().slice(0, 10);
  createSemester(
    'Demo semester',
    today,
    new Date(now + 100 * DAY).toISOString().slice(0, 10),
    true,
  );
  ensureSemester();
  const courses = seedOwnerCourses();
  const [net, plsql, c, se] = courses;
  const a1 = createAssignment({
    courseId: plsql!.id,
    title: 'Lab on cursors',
    dueAt: now + 2 * DAY,
    kind: 'group',
  });
  addSubtask(a1.id, 'Write the cursor procedures', now + DAY);
  addSubtask(a1.id, 'Test on the sample schema', null);
  createAssignment({ courseId: se!.id, title: 'SRS chapter 3', dueAt: now + 5 * DAY });
  createAssignment({ courseId: c!.id, title: 'Pointers exercises', dueAt: now - DAY });
  createAssignment({ courseId: net!.id, title: 'Subnetting worksheet', dueAt: now + 9 * DAY });
  createExam({ courseId: net!.id, type: 'midterm', startsAt: now + 6 * DAY });
  // A sample timetable for this week and next (the server normally fills this from Google Calendar).
  const monday = mondayOf(startOfZonedDay(now, 'Africa/Kigali'), 'Africa/Kigali');
  const slots: [number, number, number, number][] = [
    // [course index, weekday from Monday, start hour, hours]
    [0, 0, 8, 2],
    [1, 1, 10, 3],
    [2, 2, 8, 2],
    [3, 2, 14, 2],
    [4, 3, 9, 2],
    [5, 4, 13, 2],
  ];
  for (const week of [0, 7])
    for (const [ci, wd, h, len] of slots) {
      const start = monday + (week + wd) * DAY + h * 60 * 60 * 1000;
      applyRemote('classSessions', {
        id: `demo-class-${week}-${ci}-${wd}`,
        userId: user.id,
        courseId: courses[ci]!.id,
        googleEventId: `demo-${week}-${ci}-${wd}`,
        start,
        end: start + len * 60 * 60 * 1000,
        room: null,
        sourceCalendarId: 'demo',
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        rev: 1,
      });
    }
  addManualSession({
    assignmentId: a1.id,
    title: a1.title,
    start: monday + 3 * DAY + 15 * 60 * 60 * 1000,
    minutes: 90,
  });
  // Sample grades: credits, a few marks this semester, and a finished earlier semester for the transcript.
  const current = ensureSemester();
  const credits = [4, 4, 4, 3, 2, 2];
  courses.forEach((co, i) => setCourseGrades(co.id, { credits: credits[i]!, category: i >= 4 ? 'general' : 'major' }));
  saveMark({ courseId: net!.id, component: 'midterm', title: 'Midterm', score: 25, outOf: 30 });
  saveMark({ courseId: net!.id, component: 'cat', title: 'CAT 1', score: 13, outOf: 15 });
  saveMark({ courseId: net!.id, component: 'cat', title: 'CAT 2', score: 12, outOf: 15 });
  saveMark({ courseId: plsql!.id, component: 'midterm', title: 'Midterm', score: 22, outOf: 30 });
  saveMark({ courseId: plsql!.id, component: 'cat', title: 'Lab test', score: 26, outOf: 30 });
  saveMark({ courseId: plsql!.id, component: 'final', title: 'Final project', score: 36, outOf: 40 });
  const past = createSemester('Earlier semester', new Date(now - 200 * DAY).toISOString().slice(0, 10), new Date(now - 110 * DAY).toISOString().slice(0, 10));
  const pastCourses: [string, string, number, number, 'major' | 'general'][] = [
    ['Statistics', 'MATH 2101', 3, 15.4, 'major'],
    ['English', 'ENGL 1101', 2, 17, 'general'],
    ['MIS', 'INSY 2105', 3, 16.2, 'major'],
  ];
  pastCourses.forEach(([shortName, code, cr, mark, category], i) => {
    const co = upsertCourse({ shortName, code, title: shortName, semesterId: past.id, status: 'finished', color: ['#475569', '#D97706', '#0D9488'][i]! });
    setCourseGrades(co.id, { credits: cr, finalMark: mark, category });
  });
  save('semesters', { id: past.id, status: 'archived' });
  useApp.getState().setActiveSemester(current.id, true);
  setMeta('demoSeeded', '1');
}
