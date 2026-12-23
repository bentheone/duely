import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Gap, PillButton, Screen, T } from '@/components/ui';
import { confirmEmail } from '@/lib/auth';
import { routeAfterSignIn } from '@/features/afterSignIn';
import { useTheme } from '@/lib/theme';

/** Opened from the confirmation email: confirms the address and signs in here. */
export default function VerifyEmail() {
  const { c } = useTheme();
  const { token } = useLocalSearchParams<{ token?: string }>();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') window.history.replaceState(null, '', window.location.pathname); // drop the token from the address bar
    if (!token) {
      setError('This link is incomplete. Open it again from the email.');
      return;
    }
    confirmEmail(token)
      .then(routeAfterSignIn)
      .catch((e) =>
        setError(
          e instanceof Error ? e.message : 'This link didn’t work. Sign up again to get a new one.',
        ),
      );
  }, [token]);

  return (
    <Screen>
      <View style={{ flex: 1, justifyContent: 'center' }}>
        {error ? (
          <>
            <T v="display">Couldn’t confirm your email</T>
            <Gap h={12} />
            <T tone="muted">{error}</T>
            <Gap h={24} />
            <PillButton title="Go to sign in" onPress={() => router.replace('/onboarding/email')} />
          </>
        ) : (
          <>
            <ActivityIndicator color={c.text} />
            <Gap h={12} />
            <T tone="muted" style={{ textAlign: 'center' }}>
              Confirming your email…
            </T>
          </>
        )}
      </View>
    </Screen>
  );
}
