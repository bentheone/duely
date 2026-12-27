import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { Gap, PillButton, Screen, T } from '@/components/ui';
import { api } from '@/lib/api';
import { completeWebScopeGrant, completeWebSignIn } from '@/lib/auth';
import { takeDriveForStorage, takePendingWebAuth } from '@/lib/webAuth';
import { routeAfterSignIn } from '@/features/afterSignIn';
import { classifySignInError } from '@/features/signInErrors';
import { useTheme } from '@/lib/theme';

/** Web/desktop: Google sends the browser back here with a code after sign-in or extra consent. */
export default function OAuthCallback() {
  const { c } = useTheme();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const q = new URLSearchParams(window.location.search);
    const code = q.get('code');
    const pending = takePendingWebAuth(q.get('state'));
    const googleError = q.get('error');
    // Drop the code from the address bar and history.
    window.history.replaceState(null, '', window.location.pathname);
    if (!pending) {
      setError('This sign-in link expired. Start again.');
      return;
    }
    if (googleError || !code) {
      if (pending.purpose === 'signin')
        router.replace({
          pathname: '/onboarding',
          params: { signin: googleError === 'access_denied' ? 'cancelled' : 'denied' },
        });
      else router.replace(pending.returnTo as never);
      return;
    }
    void (async () => {
      try {
        if (pending.purpose === 'signin') {
          await routeAfterSignIn(await completeWebSignIn(code));
        } else {
          const forStorage = takeDriveForStorage();
          const scopes = await completeWebScopeGrant(code);
          if (!scopes.some((s) => s.endsWith('/drive.file')))
            throw new Error('Google Drive access wasn’t granted.');
          // Only Settings → Storage switches storage to Drive; allowing Drive for notes doesn't.
          if (forStorage) await api('/storage', { method: 'PUT', body: { provider: 'gdrive' } });
          router.replace(pending.returnTo as never);
        }
      } catch (e) {
        if (pending.purpose === 'signin') {
          const v = classifySignInError(e);
          router.replace({
            pathname: '/onboarding',
            params: { signin: v.kind, ...(v.kind === 'error' ? { message: v.message } : {}) },
          });
        } else {
          setError((e as Error).message);
        }
      }
    })();
  }, []);

  if (Platform.OS !== 'web') return <Redirect href="/" />;
  return (
    <Screen scroll={false}>
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        {error ? (
          <>
            <T v="heading">{error}</T>
            <Gap h={20} />
            <PillButton title="Back to Duely" onPress={() => router.replace('/')} />
          </>
        ) : (
          <>
            <ActivityIndicator color={c.muted} />
            <Gap h={16} />
            <T tone="muted">Signing you in…</T>
          </>
        )}
      </View>
    </Screen>
  );
}
