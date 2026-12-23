import React, { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { PASSWORD_MIN } from '@duely/shared';
import { Gap, Input, PillButton, Screen, T } from '@/components/ui';
import { resetPassword } from '@/lib/auth';
import { routeAfterSignIn } from '@/features/afterSignIn';

/** Opened from the reset email: choose a new password, then you're signed in here. */
export default function ResetPassword() {
  const params = useLocalSearchParams<{ token?: string }>();
  const [token] = useState(params.token ?? '');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') window.history.replaceState(null, '', window.location.pathname); // drop the token from the address bar
  }, []);

  const ready = password.length >= PASSWORD_MIN && password === again;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await routeAfterSignIn(await resetPassword(token, password));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This link didn’t work. Ask for a new one.');
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <Screen>
        <T v="display">This link is incomplete</T>
        <Gap h={12} />
        <T tone="muted">Open it again from the email, or ask for a new one.</T>
        <Gap h={24} />
        <PillButton
          title="Ask for a new link"
          onPress={() => router.replace('/onboarding/forgot')}
        />
      </Screen>
    );
  }

  return (
    <Screen
      footer={
        <PillButton title="Save new password" onPress={submit} loading={busy} disabled={!ready} />
      }
    >
      <T v="display">Choose a new password</T>
      <Gap h={20} />
      <Input
        value={password}
        onChangeText={setPassword}
        placeholder={`New password (at least ${PASSWORD_MIN} characters)`}
        secureTextEntry
        autoComplete="new-password"
        autoCapitalize="none"
        accessibilityLabel="New password"
      />
      <Gap h={12} />
      <Input
        value={again}
        onChangeText={setAgain}
        placeholder="Type it again"
        secureTextEntry
        autoComplete="new-password"
        autoCapitalize="none"
        accessibilityLabel="New password again"
        onSubmitEditing={() => ready && void submit()}
      />
      {again && password !== again ? (
        <>
          <Gap h={12} />
          <T tone="muted">The two passwords don’t match yet.</T>
        </>
      ) : null}
      {error ? (
        <>
          <Gap h={16} />
          <T tone="danger">{error}</T>
        </>
      ) : null}
      <Gap h={16} />
      <T v="meta" tone="muted">
        Saving signs you out of Duely on your other devices.
      </T>
    </Screen>
  );
}
