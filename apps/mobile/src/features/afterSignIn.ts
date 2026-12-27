import { router } from 'expo-router';
import type { AuthResponse } from '@/lib/auth';
import { syncNow } from '@/lib/sync/engine';
import { snapshot } from '@/lib/db/queries';
import { takeAfterSignIn } from '@/lib/aiConnect';
import { useApp } from '@/lib/store';

/**
 * After sign-in: returning users with courses go to Today, new ones to onboarding. Email accounts
 * have no Google Calendar to read a timetable from, so their onboarding starts at courses.
 */
export async function routeAfterSignIn(auth: AuthResponse): Promise<void> {
  await syncNow();
  const hasCourses = snapshot().courses.length > 0;
  const returning = auth.google.connected
    ? auth.google.calendarsConfigured && hasCourses
    : hasCourses;
  if (returning) {
    useApp.getState().setOnboarded(true);
    // Web: back to the AI connection page that asked the student to sign in.
    router.replace((takeAfterSignIn() ?? '/today') as never);
  } else {
    router.replace(auth.google.connected ? '/onboarding/calendars' : '/onboarding/courses');
  }
}
