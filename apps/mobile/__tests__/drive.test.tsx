/**
 * Drive notes: the course link asks for Drive when needed, makes the folder through the API after
 * a sync, and opens it; a refusal leaves Drive alone.
 */
import React from 'react';
import { Linking } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockApi = jest.fn();
jest.mock('@/lib/api', () => ({ api: (...a: unknown[]) => mockApi(...a) }));
const mockGrant = jest.fn();
jest.mock('@/lib/auth', () => ({ grantDriveScope: () => mockGrant() }));
const mockSync = jest.fn(async () => undefined);
jest.mock('@/lib/sync/engine', () => ({ syncNow: () => mockSync() }));
jest.mock('@/lib/demo', () => ({ DEMO: false }));
jest.mock('@/lib/store', () => {
  const state = { signedIn: true, online: true };
  return { useApp: (sel: (s: typeof state) => unknown) => sel(state) };
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CourseDriveLink } from '@/features/DriveNotes';

const status = (granted: boolean, courses: Record<string, string> = {}) => ({ granted, rootUrl: null, courses, lectures: {} });

function renderLink() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CourseDriveLink courseId="net" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
});

describe('Drive notes on a course', () => {
  test('granted: makes the folder after a sync and opens it', async () => {
    mockApi.mockImplementation(async (path: string) =>
      path === '/drive' ? status(true) : { url: 'https://drive.google.com/drive/folders/f1' },
    );
    await renderLink();
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith('/drive'));
    fireEvent.press(await screen.findByText('Make a notes folder in Drive'));
    await waitFor(() => expect(Linking.openURL).toHaveBeenCalledWith('https://drive.google.com/drive/folders/f1'));
    expect(mockGrant).not.toHaveBeenCalled();
    expect(mockSync).toHaveBeenCalled();
    expect(mockApi).toHaveBeenCalledWith('/drive/courses/net/folder', { method: 'POST' });
  });

  test('a tap before the status has loaded reads it first instead of asking Google', async () => {
    let resolveStatus: (v: unknown) => void = () => undefined;
    let calls = 0;
    mockApi.mockImplementation((path: string) => {
      if (path === '/drive') {
        calls += 1;
        // The screen's own query never answers; the tap's own read does.
        return calls === 1 ? new Promise((r) => (resolveStatus = r)) : Promise.resolve(status(true));
      }
      return Promise.resolve({ url: 'https://drive.google.com/drive/folders/f2' });
    });
    await renderLink();
    fireEvent.press(screen.getByText('Make a notes folder in Drive'));
    await waitFor(() => expect(Linking.openURL).toHaveBeenCalledWith('https://drive.google.com/drive/folders/f2'));
    expect(mockGrant).not.toHaveBeenCalled();
    resolveStatus(status(true));
  });

  test('existing folder is labelled; no Drive access asks Google first, a no stops there', async () => {
    mockApi.mockImplementation(async () => status(false, { net: 'https://drive.google.com/drive/folders/f1' }));
    mockGrant.mockResolvedValue(false);
    await renderLink();
    fireEvent.press(await screen.findByText('Notes folder in Drive'));
    await waitFor(() => expect(mockGrant).toHaveBeenCalled());
    expect(mockApi).not.toHaveBeenCalledWith('/drive/courses/net/folder', expect.anything());
    expect(Linking.openURL).not.toHaveBeenCalled();
  });
});
