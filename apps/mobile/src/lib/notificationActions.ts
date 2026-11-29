import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { MISSED_PROMPT_LATER_MS } from '@duely/shared';
import { logMissed, markAttendance } from '@/features/actions';
import { getTokens } from './api';
import { getDb } from './db/client';
import { snapshot } from './db/queries';

/** Values put in `content.data` by the notification planner (all strings). */
export type NotificationData = Partial<Record<'kind' | 'url' | 'courseId' | 'classSessionId' | 'classStart', string>>;

export const NOTIFICATION_ACTION_TASK = 'duely-notification-action';
const CATEGORY_CLASS_END = 'classEnd';
const CHANNEL_PROMPTS = 'prompts';

/** The screen a notification opens (tap, or a button that opens the app). */
export function notificationTarget(data: NotificationData): string | null {
  if (data.kind === 'classEnd' && data.courseId) {
    const q = new URLSearchParams({ courseId: data.courseId, ...(data.classSessionId ? { classSessionId: data.classSessionId } : {}) });
    return `/quick-add?${q.toString()}`;
  }
  if (data.url?.startsWith('duely://')) return `/${data.url.slice('duely://'.length)}`;
  return null;
}

function logOnce(courseId: string, classSessionId: string | undefined, answer: 'none' | 'later') {
  // The background task and the in-app listener can both see the same tap.
  const dup = snapshot().missedChecks.some((m) => m.classSessionId === (classSessionId ?? null) && m.answer === answer && Date.now() - m.at < 5 * 60_000);
  if (!dup) logMissed(courseId, answer, classSessionId);
}

/**
 * Buttons that don't open the app: answer in place and clear the notification. Returns false for
 * taps and opening buttons (the caller navigates).
 */
export async function runNotificationAction(
  action: string,
  data: NotificationData,
  n: { identifier: string; title?: string | null; body?: string | null },
): Promise<boolean> {
  const dismiss = (id = n.identifier) => Notifications.dismissNotificationAsync(id).catch(() => undefined);
  if (data.kind === 'classEnd' && data.courseId) {
    if (action === 'no') {
      logOnce(data.courseId, data.classSessionId, 'none');
      await dismiss();
      return true;
    }
    if (action === 'later') {
      logOnce(data.courseId, data.classSessionId, 'later');
      await dismiss();
      await Notifications.scheduleNotificationAsync({
        identifier: `later-${data.classSessionId ?? data.courseId}`,
        content: { title: n.title ?? undefined, body: n.body ?? undefined, data, categoryIdentifier: CATEGORY_CLASS_END },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(Date.now() + MISSED_PROMPT_LATER_MS), channelId: CHANNEL_PROMPTS },
      });
      return true;
    }
  }
  if (data.kind === 'lectureLog' && data.courseId && data.classSessionId && (action === 'missed' || action === 'cancelled')) {
    const cs = snapshot().classSessions.find((x) => x.id === data.classSessionId);
    markAttendance({ id: data.classSessionId, courseId: data.courseId, start: cs?.start ?? (Number(data.classStart) || Date.now()) }, action);
    await dismiss();
    await dismiss(`classend-${data.classSessionId}`);
    return true;
  }
  return false;
}

/** Android runs this (even with the app closed) for buttons that don't open the app. */
TaskManager.defineTask<Notifications.NotificationTaskPayload>(NOTIFICATION_ACTION_TASK, async ({ data }) => {
  try {
    if (!data || !('actionIdentifier' in data)) return;
    const res = data as unknown as {
      actionIdentifier: string;
      notification?: { request?: { identifier?: string; content?: { title?: string; body?: string; data?: NotificationData; dataString?: string } } };
    };
    const req = res.notification?.request;
    const content = req?.content ?? {};
    const payload: NotificationData = content.data ?? (content.dataString ? (JSON.parse(content.dataString) as NotificationData) : {});
    getDb();
    if (!(await getTokens())) return;
    await runNotificationAction(res.actionIdentifier, payload, { identifier: req?.identifier ?? '', title: content.title, body: content.body });
  } catch (e) {
    console.warn('notification action failed', (e as Error).message);
  }
});

export async function registerNotificationActionTask(): Promise<void> {
  if (await TaskManager.isTaskRegisteredAsync(NOTIFICATION_ACTION_TASK)) return;
  await Notifications.registerTaskAsync(NOTIFICATION_ACTION_TASK);
}
