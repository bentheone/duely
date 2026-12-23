import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { PASSWORD_MIN } from '@duely/shared';
import { Gap, Input, PillButton, Screen, Segmented, T } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { registerWithEmail, signInWithEmail } from '@/lib/auth';
import { routeAfterSignIn } from '@/features/afterSignIn';

type Mode = 'signin' | 'signup';

/** Email and password, for people who don't use Google. New accounts confirm their email first. */
export default function EmailSignIn() {
  const [mode, setMode] = useState<Mode>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim());
  const ready =
    emailOk &&
    password.length >= (mode === 'signup' ? PASSWORD_MIN : 1) &&
    (mode === 'signin' || name.trim().length > 0);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signup') {
        await registerWithEmail(name.trim(), email.trim(), password);
        setSentTo(email.trim().toLowerCase());
      } else {
        await routeAfterSignIn(await signInWithEmail(email.trim(), password));
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setSentTo(email.trim().toLowerCase());
      else setError(e instanceof Error ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <Screen back>
        <T v="display">Check your email</T>
        <Gap h={12} />
        <T tone="muted">
          We sent a link to {sentTo}. Open it to confirm your email, then sign in here with your
          password.
        </T>
        <Gap h={24} />
        <PillButton
          title="Back to sign in"
          kind="secondary"
          onPress={() => {
            setSentTo(null);
            setMode('signin');
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen
      back
      footer={
        <PillButton
          title={mode === 'signup' ? 'Create account' : 'Sign in'}
          onPress={submit}
          loading={busy}
          disabled={!ready}
        />
      }
    >
      <T v="display">{mode === 'signup' ? 'Create your account' : 'Sign in with email'}</T>
      <Gap h={20} />
      <Segmented<Mode>
        options={[
          { value: 'signin', label: 'Sign in' },
          { value: 'signup', label: 'New account' },
        ]}
        value={mode}
        onChange={(m) => {
          setMode(m);
          setError(null);
        }}
      />
      <Gap h={20} />
      {mode === 'signup' ? (
        <>
          <Input
            value={name}
            onChangeText={setName}
            placeholder="Your name"
            autoComplete="name"
            accessibilityLabel="Name"
            maxLength={120}
          />
          <Gap h={12} />
        </>
      ) : null}
      <Input
        value={email}
        onChangeText={setEmail}
        placeholder="Email"
        autoComplete="email"
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel="Email"
        maxLength={254}
      />
      <Gap h={12} />
      <Input
        value={password}
        onChangeText={setPassword}
        placeholder={
          mode === 'signup' ? `Password (at least ${PASSWORD_MIN} characters)` : 'Password'
        }
        secureTextEntry
        autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
        autoCapitalize="none"
        accessibilityLabel="Password"
        maxLength={200}
        onSubmitEditing={() => ready && void submit()}
      />
      {mode === 'signin' ? (
        <View style={{ alignItems: 'flex-start', marginTop: 12 }}>
          <Pressable
            accessibilityRole="link"
            onPress={() =>
              router.push({ pathname: '/onboarding/forgot', params: { email: email.trim() } })
            }
          >
            <T tone="muted" style={{ textDecorationLine: 'underline' }}>
              Forgot your password?
            </T>
          </Pressable>
        </View>
      ) : (
        <>
          <Gap h={12} />
          <T v="meta" tone="muted">
            Email accounts don&apos;t sync with Google Calendar or Google Tasks. You add your
            courses yourself.
          </T>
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
