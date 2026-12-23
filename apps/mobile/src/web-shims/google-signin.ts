// Web version of @react-native-google-signin/google-signin, built on Google Identity Services.
// The popup returns an authorization code only (no ID token); the API exchanges it with the
// redirect URI "postmessage" and reads the ID token from Google's token response.

type Config = { webClientId?: string; scopes?: string[] };
type SignInResult = { type: 'success'; data: { idToken: string | null; serverAuthCode: string | null; scopes: string[] } } | { type: 'cancelled'; data: null };

interface CodeClient {
  requestCode(): void;
}
interface GoogleAccounts {
  accounts: {
    oauth2: {
      initCodeClient(o: {
        client_id: string;
        scope: string;
        ux_mode: 'popup';
        select_account?: boolean;
        include_granted_scopes?: boolean;
        callback: (r: { code?: string; scope?: string; error?: string }) => void;
        error_callback?: (e: { type?: string }) => void;
      }): CodeClient;
      revoke?(hint: string, cb?: () => void): void;
    };
  };
}

export const statusCodes = {
  SIGN_IN_CANCELLED: 'SIGN_IN_CANCELLED',
  IN_PROGRESS: 'IN_PROGRESS',
  PLAY_SERVICES_NOT_AVAILABLE: 'PLAY_SERVICES_NOT_AVAILABLE',
  SIGN_IN_REQUIRED: 'SIGN_IN_REQUIRED',
} as const;

const BASE_SCOPES = ['openid', 'email', 'profile'];
let config: Config = {};
let gisLoad: Promise<GoogleAccounts> | null = null;

function loadGis(): Promise<GoogleAccounts> {
  const w = globalThis as unknown as { google?: GoogleAccounts; document?: Document };
  if (w.google?.accounts?.oauth2) return Promise.resolve(w.google);
  if (!gisLoad) {
    gisLoad = new Promise((resolve, reject) => {
      const s = w.document!.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => (w.google ? resolve(w.google) : reject(new Error('Google sign-in did not load')));
      s.onerror = () => {
        gisLoad = null;
        reject(new Error('Google sign-in did not load. Check your connection.'));
      };
      w.document!.head.appendChild(s);
    });
  }
  return gisLoad;
}

function cancelled(): Error {
  return Object.assign(new Error('Sign-in cancelled'), { code: statusCodes.SIGN_IN_CANCELLED });
}

async function requestCode(scopes: string[]): Promise<SignInResult> {
  const google = await loadGis();
  if (!config.webClientId) throw new Error('Google sign-in is not configured (GOOGLE_WEB_CLIENT_ID).');
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initCodeClient({
      client_id: config.webClientId!,
      scope: [...new Set([...BASE_SCOPES, ...scopes])].join(' '),
      ux_mode: 'popup',
      select_account: true,
      include_granted_scopes: true,
      callback: (r) => {
        if (r.error || !r.code) return r.error === 'access_denied' ? reject(cancelled()) : reject(new Error(r.error ?? 'Google sign-in failed'));
        resolve({ type: 'success', data: { idToken: null, serverAuthCode: r.code, scopes: (r.scope ?? '').split(' ').filter(Boolean) } });
      },
      error_callback: (e) => (e.type === 'popup_closed' ? reject(cancelled()) : reject(new Error(e.type ?? 'Google sign-in failed'))),
    });
    client.requestCode();
  });
}

export const GoogleSignin = {
  configure(c: Config & Record<string, unknown>) {
    config = { webClientId: c.webClientId, scopes: c.scopes };
  },
  async hasPlayServices(_?: unknown) {
    return true;
  },
  signIn(): Promise<SignInResult> {
    return requestCode(config.scopes ?? []);
  },
  addScopes({ scopes }: { scopes: string[] }): Promise<SignInResult> {
    return requestCode([...(config.scopes ?? []), ...scopes]);
  },
  async signOut() {},
  async revokeAccess() {},
};
