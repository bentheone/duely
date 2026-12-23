// Preview builds only (EXPO_PUBLIC_DUELY_DEMO=1): fills the local database with sample data and a
// signed-in local user, so web and desktop layouts can be checked without a Google account.
// Normal builds never set the flag, and nothing here talks to the API.
import { DEFAULT_SETTINGS } from '@duely/shared';
import {
  createAssignment,
  createExam,
  ensureSemester,
  addSubtask,
  seedOwnerCourses,
  createSemester,
} from '@/features/actions';
import { getMeta, setMeta, setMetaJson } from './db/repo';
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
  setMeta('demoSeeded', '1');
}
