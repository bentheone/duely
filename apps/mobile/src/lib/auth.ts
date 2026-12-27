import { Platform } from 'react-native';
import { GoogleSignin } from '@react-native-google-signin/google-signin';
import type { AuthTokens, User } from '@duely/shared';
import { api, getTokens, setTokens } from './api';
import { DRIVE_SCOPE, GOOGLE_SCOPES, GOOGLE_WEB_CLIENT_ID } from './config';
import { resetLocalData } from './db/client';
import { useApp } from './store';
import { syncNow } from './sync/engine';
import { markDriveForStorage, redirectUri as webRedirectUri } from './webAuth';

let configured = false;
function configure(extraScopes: string[] = []) {
  GoogleSignin.configure({
    webClientId: GOOGLE_WEB_CLIENT_ID,
    offlineAccess: true,
    forceCodeForRefreshToken: true,
    scopes: [...GOOGLE_SCOPES, ...extraScopes],
  });
  configured = true;
}

export interface AuthResponse extends AuthTokens {
  user: User;
  google: { connected: boolean; scopes: string[]; calendarsConfigured: boolean };
}

/** §7.1: Google sign-in → POST /auth/google with serverAuthCode + idToken. */
export async function signInWithGoogle(): Promise<AuthResponse | null> {
  if (!configured) configure();
  await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  // Web: this leaves the page for Google; sign-in finishes in /oauth-callback (completeWebSignIn).
  const res = await GoogleSignin.signIn();
  if (res.type !== 'success' || !res.data.idToken) return null;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const auth = await api<AuthResponse>('/auth/google', {
    auth: false,
    body: {
      idToken: res.data.idToken,
      serverAuthCode: res.data.serverAuthCode ?? undefined,
      timezone,
    },
  });
  return storeAuth(auth);
}

async function storeAuth(auth: AuthResponse): Promise<AuthResponse> {
  await setTokens({
    accessToken: auth.accessToken,
    refreshToken: auth.refreshToken,
    accessExpiresAt: auth.accessExpiresAt,
  });
  const st = useApp.getState();
  st.setUser(auth.user, { connected: auth.google.connected, scopes: auth.google.scopes });
  st.set({ signedIn: true });
  return auth;
}

// ---- Email and password ----

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Creates the account and emails a confirmation link; sign-in works once the link is opened. */
export async function registerWithEmail(
  name: string,
  email: string,
  password: string,
): Promise<void> {
  await api('/auth/register', { auth: false, body: { name, email, password, timezone: tz() } });
}

export async function signInWithEmail(email: string, password: string): Promise<AuthResponse> {
  return storeAuth(
    await api<AuthResponse>('/auth/login', { auth: false, body: { email, password } }),
  );
}

/** Opened from the confirmation email: confirms the address and signs in on this device. */
export async function confirmEmail(token: string): Promise<AuthResponse> {
  return storeAuth(await api<AuthResponse>('/auth/email/verify', { auth: false, body: { token } }));
}

export async function requestPasswordReset(email: string): Promise<void> {
  await api('/auth/password/forgot', { auth: false, body: { email } });
}

/** Opened from the reset email: sets the new password and signs in on this device. */
export async function resetPassword(token: string, password: string): Promise<AuthResponse> {
  return storeAuth(
    await api<AuthResponse>('/auth/password/reset', { auth: false, body: { token, password } }),
  );
}

/** Web/desktop: Google sent the browser back with a code; the API exchanges it with the same redirect URI. */
export async function completeWebSignIn(code: string): Promise<AuthResponse> {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const auth = await api<AuthResponse>('/auth/google', {
    auth: false,
    body: { serverAuthCode: code, redirectUri: webRedirectUri(), timezone },
  });
  return storeAuth(auth);
}

/** Web/desktop: finishes the extra Google Drive consent (incremental scope). */
export async function completeWebScopeGrant(code: string): Promise<string[]> {
  const out = await api<{ scopes: string[] }>('/integrations/google/code', {
    body: { serverAuthCode: code, redirectUri: webRedirectUri() },
  });
  const st = useApp.getState();
  if (st.user) st.setUser(st.user, { connected: true, scopes: out.scopes });
  return out.scopes;
}

/**
 * Incremental consent for Drive: for Drive storage (`forStorage`, Settings → Storage) or for course
 * notes folders. On the web this leaves the page; the callback sets Drive storage only for the first.
 */
export async function grantDriveScope(opts: { forStorage?: boolean } = {}): Promise<boolean> {
  if (!configured) configure();
  if (Platform.OS === 'web') markDriveForStorage(!!opts.forStorage);
  let code: string | null = null;
  try {
    const r = await GoogleSignin.addScopes({ scopes: [DRIVE_SCOPE] });
    code = r && r.type === 'success' ? r.data.serverAuthCode : null;
  } catch {
    code = null;
  }
  if (!code) {
    // Some devices don't return a fresh code from addScopes — re-run sign-in with the extra scope.
    configure([DRIVE_SCOPE]);
    const r = await GoogleSignin.signIn();
    code = r.type === 'success' ? r.data.serverAuthCode : null;
  }
  if (!code) return false;
  const out = await api<{ scopes: string[] }>('/integrations/google/code', {
    body: { serverAuthCode: code },
  });
  const st = useApp.getState();
  if (st.user) st.setUser(st.user, { connected: true, scopes: out.scopes });
  return out.scopes.includes(DRIVE_SCOPE);
}

export async function refreshMe(): Promise<void> {
  const me = await api<{ user: User; google: { connected: boolean; scopes: string[] } }>('/me');
  useApp.getState().setUser(me.user, me.google);
}

export async function signOut(): Promise<void> {
  const t = await getTokens();
  try {
    await syncNow();
  } catch {
    // ignore
  }
  if (t)
    await api('/auth/logout', { auth: false, body: { refreshToken: t.refreshToken } }).catch(
      () => undefined,
    );
  try {
    if (!configured) configure();
    await GoogleSignin.signOut();
  } catch {
    // ignore
  }
  await setTokens(null);
  resetLocalData();
  useApp.setState({
    signedIn: false,
    onboarded: false,
    user: null,
    googleConnected: false,
    scopes: [],
  });
}
