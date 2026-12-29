/**
 * Connect your AI: Settings shows Duely's address and the connected apps (Disconnect asks first);
 * the consent page shows who is asking and sends the answer back.
 */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockApi = jest.fn();
jest.mock('@/lib/api', () => ({ api: (...a: unknown[]) => mockApi(...a) }));
jest.mock('@/lib/config', () => ({ API_URL: 'https://api.duely.test' }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
let mockParams: Record<string, string> = {};
let mockSignedIn = true;
jest.mock('@/lib/store', () => ({
  useApp: (sel: (s: Record<string, unknown>) => unknown) => sel({ signedIn: mockSignedIn, online: true, user: { name: 'Ben', email: 'ben@example.com' } }),
  useTz: () => 'Africa/Kigali',
}));

import AiConnect from '@/app/ai-connect';
import ConnectAi from '@/app/connect-ai';

function wrap(el: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockSignedIn = true;
});

describe('Connect your AI', () => {
  test('Settings: the address, steps, and Disconnect after a yes', async () => {
    mockApi.mockImplementation(async (path: string) =>
      path === '/ai/connections' ? [{ id: 'c1', name: 'Claude', createdAt: Date.UTC(2026, 11, 27), lastUsedAt: null }] : { ok: true },
    );
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.find((b) => b.text === 'Disconnect')?.onPress?.());
    await wrap(<AiConnect />);
    expect(screen.getByText('https://api.duely.test/mcp')).toBeTruthy();
    expect(screen.getByText('ChatGPT')).toBeTruthy();
    fireEvent.press(await screen.findByText('Disconnect'));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/ai/connections/c1', { method: 'DELETE' }));
    expect(alert).toHaveBeenCalled();
  });

  test('Settings: adding is off until the student turns it on for that AI', async () => {
    let fail = false;
    mockApi.mockImplementation(async (path: string) => {
      if (path === '/ai/connections') return [{ id: 'c1', name: 'Claude', createdAt: Date.UTC(2026, 11, 27), lastUsedAt: null, canWrite: false }];
      if (fail) throw new Error('offline');
      return { ok: true };
    });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await wrap(<AiConnect />);
    const sw = await screen.findByLabelText('Let Claude add things');
    expect(sw.props.value).toBe(false);
    fireEvent(sw, 'valueChange', true);
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/ai/connections/c1', { method: 'PATCH', body: { canWrite: true } }));
    await waitFor(() => expect(screen.getByLabelText('Let Claude add things').props.value).toBe(true));
    // The server can't be reached: the switch goes back and says so.
    fail = true;
    fireEvent(screen.getByLabelText('Let Claude add things'), 'valueChange', false);
    await waitFor(() => expect(alert).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByLabelText('Let Claude add things').props.value).toBe(true));
  });

  test('Consent: who is asking and what it can see; Allow sends the approval', async () => {
    mockParams = { request: 'sealed-req' };
    mockApi.mockImplementation(async (path: string) =>
      path.startsWith('/oauth/request') ? { clientName: 'Claude', redirectHost: 'claude.ai' } : { redirect: 'https://claude.ai/cb?code=x' },
    );
    await wrap(<ConnectAi />);
    expect(await screen.findByText('Allow Claude to read your Duely?')).toBeTruthy();
    expect(screen.getByText(/goes back to claude\.ai/)).toBeTruthy();
    expect(screen.getByText(/It can only read/)).toBeTruthy();
    fireEvent.press(screen.getByText('Allow Claude'));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/oauth/approve', { body: { request: 'sealed-req' } }));
  });

  test('Consent while signed out asks to sign in first', async () => {
    mockSignedIn = false;
    mockParams = { request: 'sealed-req' };
    await wrap(<ConnectAi />);
    expect(screen.getByText('Sign in to Duely')).toBeTruthy();
    expect(mockApi).not.toHaveBeenCalled();
  });
});
