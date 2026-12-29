import { Redirect } from 'expo-router';
import { takeAfterSignIn } from '@/lib/aiConnect';
import { useApp } from '@/lib/store';

/** Gate: sign-in → onboarding → Today. */
export default function Index() {
  const signedIn = useApp((s) => s.signedIn);
  const onboarded = useApp((s) => s.onboarded);
  const googleConnected = useApp((s) => s.googleConnected);
  if (!signedIn) return <Redirect href="/onboarding" />;
  if (!onboarded)
    return <Redirect href={googleConnected ? '/onboarding/calendars' : '/onboarding/courses'} />;
  // Web: back to the AI connection page that sent the student to sign in.
  const after = takeAfterSignIn();
  if (after) return <Redirect href={after as never} />;
  return <Redirect href="/today" />;
}
