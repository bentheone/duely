// Web version of expo-notifications on the browser Notification API. Reminders are kept while the
// page (or the desktop app) is open and fire as system notifications; Duely re-plans them on every
// sync, so a reload loses nothing. Action buttons don't exist on web; a click opens the screen.

type Content = { title?: string | null; body?: string | null; data?: Record<string, unknown>; categoryIdentifier?: string };
type Trigger =
  | null
  | { type: 'date'; date: Date | number }
  | { type: 'timeInterval'; seconds: number }
  | { type: 'weekly'; weekday: number; hour: number; minute: number }
  | { type: 'daily'; hour: number; minute: number }
  | Record<string, unknown>;
type Request = { identifier: string; content: Content; trigger: Trigger };
export type NotificationContentInput = Content;
export type NotificationTriggerInput = Trigger;
export type NotificationResponse = { actionIdentifier: string; notification: { date: number; request: Request } };
export type NotificationTaskPayload = unknown;

export enum AndroidImportance {
  MIN = 1,
  LOW = 2,
  DEFAULT = 3,
  HIGH = 4,
  MAX = 5,
}
export enum SchedulableTriggerInputTypes {
  CALENDAR = 'calendar',
  DAILY = 'daily',
  WEEKLY = 'weekly',
  MONTHLY = 'monthly',
  YEARLY = 'yearly',
  DATE = 'date',
  TIME_INTERVAL = 'timeInterval',
}
export const DEFAULT_ACTION_IDENTIFIER = 'expo.modules.notifications.actions.DEFAULT';

const MAX_TIMEOUT = 2_147_000_000; // ~24.8 days: setTimeout's limit; later ones wait for the next plan.
const scheduled = new Map<string, { request: Request; timer: ReturnType<typeof setTimeout> | null }>();
const shown = new Map<string, Notification>();
const listeners = new Set<(r: NotificationResponse) => void>();

const supported = () => typeof Notification !== 'undefined';

function nextFire(t: Trigger, from = Date.now()): number | null {
  if (!t) return from;
  const x = t as Record<string, unknown>;
  if (x.type === 'date') return new Date(x.date as Date | number).getTime();
  if (x.type === 'timeInterval') return from + Number(x.seconds) * 1000;
  if (x.type === 'daily' || x.type === 'weekly') {
    const d = new Date(from);
    d.setHours(Number(x.hour), Number(x.minute), 0, 0);
    if (x.type === 'weekly') {
      const want = Number(x.weekday) - 1; // expo: 1 = Sunday
      d.setDate(d.getDate() + ((want - d.getDay() + 7) % 7));
    }
    if (d.getTime() <= from) d.setDate(d.getDate() + (x.type === 'weekly' ? 7 : 1));
    return d.getTime();
  }
  return null;
}

function show(req: Request) {
  if (!supported() || Notification.permission !== 'granted') return;
  const n = new Notification(req.content.title ?? 'Duely', { body: req.content.body ?? undefined, tag: req.identifier });
  shown.set(req.identifier, n);
  n.onclick = () => {
    globalThis.focus?.();
    n.close();
    const r: NotificationResponse = { actionIdentifier: DEFAULT_ACTION_IDENTIFIER, notification: { date: Date.now(), request: req } };
    listeners.forEach((fn) => fn(r));
  };
}

function arm(req: Request) {
  const at = nextFire(req.trigger);
  const entry = { request: req, timer: null as ReturnType<typeof setTimeout> | null };
  scheduled.set(req.identifier, entry);
  if (at == null) return;
  const wait = Math.max(0, at - Date.now());
  if (wait > MAX_TIMEOUT) return;
  entry.timer = setTimeout(() => {
    show(req);
    const t = req.trigger as Record<string, unknown> | null;
    if (t && (t.type === 'daily' || t.type === 'weekly')) arm(req);
    else scheduled.delete(req.identifier);
  }, wait);
}

export function setNotificationHandler(_: unknown): void {}
export async function setNotificationChannelAsync(_id: string, _c: unknown): Promise<null> {
  return null;
}
export async function setNotificationCategoryAsync(_id: string, _a: unknown): Promise<null> {
  return null;
}
export async function registerTaskAsync(_name: string): Promise<null> {
  return null;
}

function perm() {
  const p = supported() ? Notification.permission : 'denied';
  const status = p === 'granted' ? 'granted' : p === 'denied' ? 'denied' : 'undetermined';
  return { status, granted: p === 'granted', canAskAgain: p === 'default', expires: 'never' as const };
}
export async function getPermissionsAsync() {
  return perm();
}
export async function requestPermissionsAsync() {
  if (supported() && Notification.permission === 'default') await Notification.requestPermission();
  return perm();
}

export async function scheduleNotificationAsync(r: { identifier?: string; content: Content; trigger: Trigger }): Promise<string> {
  const identifier = r.identifier ?? `n-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await cancelScheduledNotificationAsync(identifier);
  arm({ identifier, content: r.content, trigger: r.trigger });
  return identifier;
}
export async function getAllScheduledNotificationsAsync(): Promise<Request[]> {
  return [...scheduled.values()].map((e) => e.request);
}
export async function cancelScheduledNotificationAsync(id: string): Promise<void> {
  const e = scheduled.get(id);
  if (e?.timer) clearTimeout(e.timer);
  scheduled.delete(id);
}
export async function cancelAllScheduledNotificationsAsync(): Promise<void> {
  for (const id of [...scheduled.keys()]) await cancelScheduledNotificationAsync(id);
}
export async function dismissNotificationAsync(id: string): Promise<void> {
  shown.get(id)?.close();
  shown.delete(id);
}
export function addNotificationResponseReceivedListener(fn: (r: NotificationResponse) => void) {
  listeners.add(fn);
  return { remove: () => listeners.delete(fn) };
}
export function addNotificationReceivedListener(_fn: unknown) {
  return { remove: () => undefined };
}
export function getLastNotificationResponse(): NotificationResponse | null {
  return null;
}
export function clearLastNotificationResponse(): void {}
