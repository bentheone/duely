// Web version of @react-native-google-signin/google-signin. Signing in leaves the page for Google
// and comes back to /oauth-callback (see lib/webAuth.ts), so these calls never resolve here.
import { beginWebGoogleAuth } from '@/lib/webAuth';

type Config = { webClientId?: string; scopes?: string[] };

export const statusCodes = {
  SIGN_IN_CANCELLED: 'SIGN_IN_CANCELLED',
  IN_PROGRESS: 'IN_PROGRESS',
  PLAY_SERVICES_NOT_AVAILABLE: 'PLAY_SERVICES_NOT_AVAILABLE',
  SIGN_IN_REQUIRED: 'SIGN_IN_REQUIRED',
} as const;

let config: Config = {};
const here = () => window.location.pathname + window.location.search;

export const GoogleSignin = {
  configure(c: Config & Record<string, unknown>) {
    config = { webClientId: c.webClientId, scopes: c.scopes };
  },
  async hasPlayServices(_?: unknown) {
    return true;
  },
  signIn(): Promise<never> {
    return beginWebGoogleAuth('signin', config.scopes ?? [], '/');
  },
  addScopes({ scopes }: { scopes: string[] }): Promise<never> {
    return beginWebGoogleAuth('drive', [...(config.scopes ?? []), ...scopes], here());
  },
  async signOut() {},
  async revokeAccess() {},
};
