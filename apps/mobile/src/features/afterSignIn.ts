import { router } from 'expo-router';
import type { AuthResponse } from '@/lib/auth';
import { syncNow } from '@/lib/sync/engine';
import { snapshot } from '@/lib/db/queries';
import { useApp } from '@/lib/store';

/** After Google sign-in: returning users with courses go to Today, new ones to onboarding. */
export async function routeAfterSignIn(auth: AuthResponse): Promise<void> {
  await syncNow();
  const returning = auth.google.calendarsConfigured && snapshot().courses.length > 0;
  if (returning) {
    useApp.getState().setOnboarded(true);
    router.replace('/today');
  } else {
    router.replace('/onboarding/calendars');
  }
}
