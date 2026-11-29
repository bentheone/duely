import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import {
  parseHHMM,
  planNotifications,
  type PlannedNotification,
} from '@duely/shared';
import { snapshot } from './db/queries';
import { getMeta, setMeta } from './db/repo';
import { openFromNotification } from './pendingRoute';
import { notificationTarget, runNotificationAction, type NotificationData } from './notificationActions';
import { currentSettings, currentTz } from './store';

export const CHANNEL_REMINDERS = 'reminders';
export const CHANNEL_PROMPTS = 'prompts';
export const CHANNEL_COMMUNITY = 'community';
export const CATEGORY_CLASS_END = 'classEnd';
export const CATEGORY_LECTURE_LOG = 'lectureLog';
const WEEKLY_ID = 'weekly-review';
/** Bump when notification content/actions change, so already-scheduled ones are replaced. */
const PLAN_VERSION = '2';

let initialized = false;

export async function initNotifications(): Promise<void> {
  if (initialized) return;
  initialized = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_REMINDERS, {
      name: 'Due reminders',
      importance: Notifications.AndroidImportance.HIGH,
    });
    await Notifications.setNotificationChannelAsync(CHANNEL_COMMUNITY, {
      name: 'Community posts',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
    await Notifications.setNotificationChannelAsync(CHANNEL_PROMPTS, {
      name: 'Missed-assignment checks',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }
  // §8.2 class-end prompt actions: Add (opens Quick add) / No (logs none) / Later (+2 h).
  // Buttons that don't open the app run in the background task (notificationActions.ts).
  await Notifications.setNotificationCategoryAsync(CATEGORY_CLASS_END, [
    { identifier: 'add', buttonTitle: 'Add', options: { opensAppToForeground: true } },
    { identifier: 'no', buttonTitle: 'No', options: { opensAppToForeground: false } },
    { identifier: 'later', buttonTitle: 'Later', options: { opensAppToForeground: false } },
  ]);
  await Notifications.setNotificationCategoryAsync(CATEGORY_LECTURE_LOG, [
    { identifier: 'log', buttonTitle: 'Log it', options: { opensAppToForeground: true } },
    { identifier: 'missed', buttonTitle: 'Missed it', options: { opensAppToForeground: false } },
    { identifier: 'cancelled', buttonTitle: 'Cancelled', options: { opensAppToForeground: false } },
  ]);
}

export async function requestNotificationPermission(): Promise<boolean> {
  const cur = await Notifications.getPermissionsAsync();
  if (cur.granted) return true;
  const r = await Notifications.requestPermissionsAsync();
  return r.granted;
}

function contentFor(n: PlannedNotification): Notifications.NotificationContentInput {
  return {
    title: n.title,
    body: n.body,
    data: { ...n.data, kind: n.kind },
    categoryIdentifier: n.kind === 'classEnd' ? CATEGORY_CLASS_END : n.kind === 'lectureLog' ? CATEGORY_LECTURE_LOG : undefined,
  };
}

/** Diff-schedules the 30-day plan (§8.2) so unchanged notifications aren't churned. */
export async function applyNotificationPlan(): Promise<void> {
  const snap = snapshot();
  const settings = currentSettings();
  const answered = new Set(snap.missedChecks.filter((m) => m.classSessionId && m.answer !== 'later').map((m) => m.classSessionId!));
  const plan = planNotifications({
    now: Date.now(),
    tz: currentTz(),
    settings,
    courses: snap.courses,
    assignments: snap.assignments,
    exams: snap.exams,
    sessions: snap.sessions,
    classSessions: snap.classSessions,
    answeredClassSessionIds: answered,
    lectures: snap.lectures,
    attendance: snap.attendance,
  }).slice(0, 400); // stay well under OS limits
  const wanted = new Map(plan.map((p) => [p.id, p]));
  const fresh = getMeta('notificationPlanVersion') !== PLAN_VERSION;
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const have = new Set<string>();
  for (const s of scheduled) {
    if (s.identifier === WEEKLY_ID || s.identifier.startsWith('later-')) continue;
    const w = wanted.get(s.identifier);
    const sameBody = w && s.content.title === w.title && s.content.body === w.body;
    if (fresh || !w || !sameBody) await Notifications.cancelScheduledNotificationAsync(s.identifier);
    else have.add(s.identifier);
  }
  for (const p of plan) {
    if (have.has(p.id)) continue;
    await Notifications.scheduleNotificationAsync({
      identifier: p.id,
      content: contentFor(p),
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: new Date(p.at),
        channelId: p.kind === 'classEnd' ? CHANNEL_PROMPTS : CHANNEL_REMINDERS,
      },
    });
  }
  await scheduleWeekly();
  setMeta('notificationPlanVersion', PLAN_VERSION);
}

async function scheduleWeekly(): Promise<void> {
  const { missedCheck } = currentSettings();
  await Notifications.cancelScheduledNotificationAsync(WEEKLY_ID).catch(() => undefined);
  if (!missedCheck.weekly) return;
  const { h, m } = parseHHMM(missedCheck.weeklyTime);
  await Notifications.scheduleNotificationAsync({
    identifier: WEEKLY_ID,
    content: { title: 'Anything missed?', body: 'Quick weekly check of your courses.', data: { url: 'duely://weekly-check' } },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
      weekday: missedCheck.weeklyDay + 1, // expo: 1 = Sunday
      hour: h,
      minute: m,
      channelId: CHANNEL_PROMPTS,
    },
  });
}

async function handleResponse(r: Notifications.NotificationResponse) {
  const content = r.notification.request.content;
  const data = (content.data ?? {}) as NotificationData;
  const handled = await runNotificationAction(r.actionIdentifier, data, {
    identifier: r.notification.request.identifier,
    title: content.title,
    body: content.body,
  });
  if (handled) return;
  // Opening buttons don't clear the notification on Android; taps do, this is harmless then.
  await Notifications.dismissNotificationAsync(r.notification.request.identifier).catch(() => undefined);
  const target = notificationTarget(data);
  if (target) openFromNotification(target);
}

export function listenToNotificationResponses(): () => void {
  const sub = Notifications.addNotificationResponseReceivedListener((r) => void handleResponse(r));
  // Cold start via a notification tap/action: navigation waits for the app to be ready (pendingRoute).
  const last = Notifications.getLastNotificationResponse();
  if (last) {
    Notifications.clearLastNotificationResponse();
    void handleResponse(last);
  }
  return () => sub.remove();
}
