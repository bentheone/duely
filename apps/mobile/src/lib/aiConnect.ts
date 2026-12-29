import { Platform } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { API_URL } from '@/lib/config';
import { useApp } from '@/lib/store';

/** Duely's MCP server: the one address a student pastes into Claude or ChatGPT. */
export const MCP_URL = `${API_URL}/mcp`;

export interface AiConnection {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  /** This AI may add things (asking first each time). Off until the student turns it on. */
  canWrite?: boolean;
}

const KEY = ['ai-connections'] as const;

export function useAiConnections() {
  const ok = useApp((s) => s.signedIn && s.online);
  return useQuery({ queryKey: KEY, queryFn: () => api<AiConnection[]>('/ai/connections'), enabled: ok, staleTime: 30_000 });
}

export function useDisconnectAi() {
  const qc = useQueryClient();
  return async (id: string) => {
    await api(`/ai/connections/${id}`, { method: 'DELETE' });
    await qc.invalidateQueries({ queryKey: KEY });
  };
}

export function useSetAiCanWrite() {
  const qc = useQueryClient();
  return async (id: string, canWrite: boolean) => {
    const show = (v: boolean) =>
      qc.setQueryData<AiConnection[]>(KEY, (rows) => rows?.map((x) => (x.id === id ? { ...x, canWrite: v } : x)));
    show(canWrite);
    try {
      await api(`/ai/connections/${id}`, { method: 'PATCH', body: { canWrite } });
    } catch (e) {
      show(!canWrite);
      throw e;
    }
  };
}

/** Web: where to come back after signing in (the consent page while it waits for sign-in). */
const AFTER_SIGN_IN = 'duely.afterSignIn';
export function rememberAfterSignIn(href: string) {
  if (Platform.OS === 'web' && typeof sessionStorage !== 'undefined') sessionStorage.setItem(AFTER_SIGN_IN, href);
}
export function takeAfterSignIn(): string | null {
  if (Platform.OS !== 'web' || typeof sessionStorage === 'undefined') return null;
  const v = sessionStorage.getItem(AFTER_SIGN_IN);
  sessionStorage.removeItem(AFTER_SIGN_IN);
  // Only our own consent page, never another address.
  return v && v.startsWith('/connect-ai?') ? v : null;
}
