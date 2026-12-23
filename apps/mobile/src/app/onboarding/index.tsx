import React, { useEffect, useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { router, useLocalSearchParams } from 'expo-router';
import { Gap, PillButton, Screen, T } from '@/components/ui';
import { signInWithGoogle } from '@/lib/auth';
import { routeAfterSignIn } from '@/features/afterSignIn';
import { AnimatedLogo } from '@/components/AnimatedLogo';
import { useTheme } from '@/lib/theme';
import { RequestAccessSheet } from '@/features/RequestAccess';
import { classifySignInError } from '@/features/signInErrors';

/** One question per screen (§11.3 onboarding): Sign in with Google. */
export default function Welcome() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [intro, setIntro] = useState(false);
  // Shown after any failed/cancelled attempt: non-testers often just see Google's "Access blocked" page.
  const [tried, setTried] = useState(false);
  const [ask, setAsk] = useState<{ open: boolean; reason?: string | null }>({ open: false });
  // Web/desktop: /oauth-callback comes back here when Google sign-in didn't finish.
  const { signin, message } = useLocalSearchParams<{ signin?: string; message?: string }>();
  useEffect(() => {
    if (!signin) return;
    setTried(true);
    if (signin === 'denied') setAsk({ open: true });
    else if (signin === 'error') setError(message ?? 'Sign-in failed. Try again.');
  }, [signin, message]);
  // Mac app: Google sign-in opens in the user's browser, and the app comes back when it's done.
  const [inBrowser, setInBrowser] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    const on = () => {
      setInBrowser(true);
      setBusy(false);
    };
    window.addEventListener('duely:signin-in-browser', on);
    return () => window.removeEventListener('duely:signin-in-browser', on);
  }, []);
  const { scheme } = useTheme();
  const { width } = useWindowDimensions();

  async function go() {
    setBusy(true);
    setError(null);
    try {
      const auth = await signInWithGoogle();
      if (!auth) {
        setTried(true);
        return;
      }
      await routeAfterSignIn(auth);
    } catch (e) {
      setTried(true);
      const v = classifySignInError(e);
      if (v.kind === 'cancelled') return;
      if (v.kind === 'denied') {
        setAsk({ open: true, reason: v.detail });
        return;
      }
      setError(v.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen
      scroll={false}
      footer={
        intro ? (
          <Animated.View entering={FadeInDown.duration(420)}>
            <PillButton title="Sign in with Google" onPress={go} loading={busy} />
            <Gap h={10} />
            <PillButton
              title="Use email instead"
              kind="secondary"
              onPress={() => router.push('/onboarding/email')}
            />
          </Animated.View>
        ) : (
          <View style={{ height: 56 }} />
        )
      }
    >
      <View style={{ flex: 1, justifyContent: 'center', paddingBottom: 80 }}>
        <AnimatedLogo
          width={Math.min(width - 56, 240)}
          dark={scheme === 'dark'}
          onDone={() => setIntro(true)}
        />
        <Gap h={20} />
        {intro ? (
          <Animated.View entering={FadeIn.duration(500)}>
            <T v="body" tone="muted" style={{ fontSize: 17, lineHeight: 25 }}>
              Every assignment, class and exam — on time.
            </T>
          </Animated.View>
        ) : (
          <View style={{ height: 25 }} />
        )}
        {inBrowser && !error ? (
          <>
            <Gap h={24} />
            <T tone="muted">
              Finish signing in with Google in your browser. Duely comes back here when you're done.
            </T>
          </>
        ) : null}
        {error ? (
          <>
            <Gap h={24} />
            <T tone="danger">{error}</T>
          </>
        ) : null}
      </View>
      {intro && (tried || error) ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setAsk({ open: true })}
          hitSlop={8}
          style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'center' }}
        >
          <T v="small" tone="muted">
            Can’t sign in? <T v="small">Request access</T>
          </T>
        </Pressable>
      ) : null}
      <RequestAccessSheet
        visible={ask.open}
        reason={ask.reason}
        onClose={() => setAsk({ open: false })}
      />
    </Screen>
  );
}
