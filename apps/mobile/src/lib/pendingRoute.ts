import { create } from 'zustand';

/**
 * Where a tapped notification wants to go. The root layout opens it once navigation is ready and the
 * start-up redirect (index → Today) has run — pushing earlier was lost on a cold start.
 */
export const usePendingRoute = create<{ href: string | null }>(() => ({ href: null }));

export function openFromNotification(href: string) {
  usePendingRoute.setState({ href });
}

export function takePendingRoute(): string | null {
  const { href } = usePendingRoute.getState();
  if (href) usePendingRoute.setState({ href: null });
  return href;
}
