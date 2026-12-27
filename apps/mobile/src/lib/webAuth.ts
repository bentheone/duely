// Google sign-in for the web and desktop apps: a full-page redirect to Google and back to
// /oauth-callback (a popup can't talk back to a cross-origin-isolated page, which the on-device
// database needs). The API exchanges the code with the same redirect URI.
import { API_URL, GOOGLE_WEB_CLIENT_ID } from './config';

export const OAUTH_CALLBACK_PATH = '/oauth-callback';
const KEY = 'duely.oauth.pending';
const BASE_SCOPES = ['openid', 'email', 'profile'];

export type WebAuthPurpose = 'signin' | 'drive';
export interface PendingWebAuth {
  state: string;
  purpose: WebAuthPurpose;
  returnTo: string;
  at: number;
}

interface CodeClient {
  requestCode(): void;
}
interface Gis {
  accounts: {
    oauth2: {
      initCodeClient(o: {
        client_id: string;
        scope: string;
        ux_mode: 'redirect';
        redirect_uri: string;
        state: string;
        select_account?: boolean;
        include_granted_scopes?: boolean;
      }): CodeClient;
    };
  };
}

export function redirectUri(): string {
  return `${window.location.origin}${OAUTH_CALLBACK_PATH}`;
}

let gisLoad: Promise<Gis> | null = null;
function loadGis(): Promise<Gis> {
  const w = window as unknown as { google?: Gis };
  if (w.google?.accounts?.oauth2) return Promise.resolve(w.google);
  if (!gisLoad) {
    gisLoad = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () =>
        w.google ? resolve(w.google) : reject(new Error('Google sign-in did not load.'));
      s.onerror = () => {
        gisLoad = null;
        reject(new Error('No connection. Try again when you’re online.'));
      };
      document.head.appendChild(s);
    });
  }
  return gisLoad;
}

async function clientId(): Promise<string> {
  if (GOOGLE_WEB_CLIENT_ID) return GOOGLE_WEB_CLIENT_ID;
  // Builds without the ID read it from the API (it's public: every Duely client carries it).
  const res = await fetch(`${API_URL}/config/web`).catch(() => null);
  const id = res?.ok
    ? ((await res.json()) as { googleWebClientId?: string }).googleWebClientId
    : undefined;
  if (!id) throw new Error('No connection. Try again when you’re online.');
  return id;
}

/** Leaves the page for Google's consent screen; Google sends the browser back to /oauth-callback. */
export async function beginWebGoogleAuth(
  purpose: WebAuthPurpose,
  scopes: string[],
  returnTo: string,
): Promise<never> {
  const [google, client_id] = await Promise.all([loadGis(), clientId()]);
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const state = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const pending: PendingWebAuth = { state, purpose, returnTo, at: Date.now() };
  sessionStorage.setItem(KEY, JSON.stringify(pending));
  google.accounts.oauth2
    .initCodeClient({
      client_id,
      scope: [...new Set([...BASE_SCOPES, ...scopes])].join(' '),
      ux_mode: 'redirect',
      redirect_uri: redirectUri(),
      state,
      select_account: purpose === 'signin',
      include_granted_scopes: true,
    })
    .requestCode();
  return new Promise<never>(() => undefined); // the page is navigating away
}

/** The pending request whose state matches (once; expires after 15 minutes). */
export function takePendingWebAuth(state: string | null): PendingWebAuth | null {
  const raw = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  if (!raw || !state) return null;
  try {
    const p = JSON.parse(raw) as PendingWebAuth;
    return p.state === state && Date.now() - p.at < 15 * 60_000 ? p : null;
  } catch {
    return null;
  }
}

/**
 * Whether the Drive permission being asked for is to store files in Drive (Settings → Storage), so the
 * callback switches storage to Drive only then, not when Drive is allowed for course notes.
 */
const DRIVE_FOR_STORAGE = 'duely.oauth.driveForStorage';
export function markDriveForStorage(forStorage: boolean) {
  if (typeof sessionStorage === 'undefined') return;
  if (forStorage) sessionStorage.setItem(DRIVE_FOR_STORAGE, '1');
  else sessionStorage.removeItem(DRIVE_FOR_STORAGE);
}
export function takeDriveForStorage(): boolean {
  if (typeof sessionStorage === 'undefined') return false;
  const v = sessionStorage.getItem(DRIVE_FOR_STORAGE) === '1';
  sessionStorage.removeItem(DRIVE_FOR_STORAGE);
  return v;
}
