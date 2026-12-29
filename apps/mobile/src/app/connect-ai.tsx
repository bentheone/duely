import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Card, Gap, PillButton, Screen, T } from '@/components/ui';
import { api } from '@/lib/api';
import { rememberAfterSignIn } from '@/lib/aiConnect';
import { useApp } from '@/lib/store';
import { useTheme } from '@/lib/theme';

/**
 * Web: an AI app (Claude, ChatGPT) asks to read the student's Duely. They sign in if needed, see who
 * is asking, and allow or decline; the answer goes back to that app.
 */
const CAN_SEE = ['Your classes and schedule', 'Courses, assignments and exams', 'Marks, averages and your transcript', 'Lecture notes and attendance'];

export default function ConnectAi() {
  const { c } = useTheme();
  const { request } = useLocalSearchParams<{ request?: string }>();
  const signedIn = useApp((s) => s.signedIn);
  const user = useApp((s) => s.user);
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const info = useQuery({
    queryKey: ['oauth-request', request],
    queryFn: () => api<{ clientName: string; redirectHost: string }>(`/oauth/request?request=${encodeURIComponent(request ?? '')}`),
    enabled: signedIn && !!request,
    retry: false,
  });

  useEffect(() => {
    if (!signedIn && request) rememberAfterSignIn(`/connect-ai?request=${encodeURIComponent(request)}`);
  }, [signedIn, request]);

  async function answer(kind: 'allow' | 'deny') {
    setBusy(kind);
    setError(null);
    try {
      const r = await api<{ redirect: string }>(kind === 'allow' ? '/oauth/approve' : '/oauth/deny', { body: { request } });
      if (Platform.OS === 'web') window.location.assign(r.redirect);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  if (!request) {
    return (
      <Screen back>
        <T v="title">Connect your AI</T>
        <Gap h={12} />
        <T tone="muted">Start from Claude or ChatGPT. They bring you here to allow Duely.</T>
      </Screen>
    );
  }

  if (!signedIn) {
    return (
      <Screen>
        <T v="display">Connect your AI</T>
        <Gap h={12} />
        <T tone="muted">Sign in to Duely first. You'll come back here to allow the connection.</T>
        <Gap h={24} />
        <PillButton title="Sign in to Duely" onPress={() => router.push('/onboarding')} />
      </Screen>
    );
  }

  if (info.isLoading) {
    return (
      <Screen>
        <ActivityIndicator color={c.muted} />
      </Screen>
    );
  }

  if (info.isError || !info.data) {
    return (
      <Screen>
        <T v="title">This request has expired</T>
        <Gap h={12} />
        <T tone="muted">Go back to your AI app and connect Duely again.</T>
      </Screen>
    );
  }

  const { clientName, redirectHost } = info.data;
  return (
    <Screen>
      <T v="display">Allow {clientName} to read your Duely?</T>
      <Gap h={12} />
      <T tone="muted">
        Signed in as {user?.email ?? user?.name ?? 'you'}. Your answer goes back to {redirectHost || 'the app that asked'}.
      </T>
      <Gap h={24} />
      <Card>
        <T v="meta" tone="muted">
          It can see
        </T>
        <Gap h={8} />
        {CAN_SEE.map((x) => (
          <T key={x} style={{ paddingVertical: 4 }}>
            {x}
          </T>
        ))}
        <Gap h={12} />
        <T v="small" tone="muted">
          It can only read. It can't add or change anything unless you turn that on for it later in Settings → Connect your AI, where you can also disconnect it any time.
        </T>
      </Card>
      <Gap h={24} />
      {error ? (
        <>
          <T v="small" tone="danger">
            {error}
          </T>
          <Gap h={12} />
        </>
      ) : null}
      <View style={{ gap: 12 }}>
        <PillButton title={`Allow ${clientName}`} loading={busy === 'allow'} disabled={!!busy} onPress={() => void answer('allow')} />
        <PillButton title="Don't allow" kind="secondary" loading={busy === 'deny'} disabled={!!busy} onPress={() => void answer('deny')} />
      </View>
    </Screen>
  );
}
