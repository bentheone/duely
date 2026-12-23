import React, { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { Gap, Input, PillButton, Screen, T } from '@/components/ui';
import { requestPasswordReset } from '@/lib/auth';

/** Emails a link to choose a new password. The answer is the same whether or not the email has an account. */
export default function ForgotPassword() {
  const params = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(params.email ?? '');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await requestPasswordReset(email.trim());
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen
      back
      footer={
        sent ? null : (
          <PillButton
            title="Send reset link"
            onPress={submit}
            loading={busy}
            disabled={!/^\S+@\S+\.\S+$/.test(email.trim())}
          />
        )
      }
    >
      <T v="display">Reset your password</T>
      <Gap h={12} />
      {sent ? (
        <T tone="muted">
          If {email.trim()} has a Duely account, a link to choose a new password is on its way. It
          works for 30 minutes.
        </T>
      ) : (
        <>
          <T tone="muted">Enter your account's email and we'll send you a link.</T>
          <Gap h={20} />
          <Input
            value={email}
            onChangeText={setEmail}
            placeholder="Email"
            autoComplete="email"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Email"
            onSubmitEditing={() => void submit()}
          />
        </>
      )}
      {error ? (
        <>
          <Gap h={16} />
          <T tone="danger">{error}</T>
        </>
      ) : null}
    </Screen>
  );
}
