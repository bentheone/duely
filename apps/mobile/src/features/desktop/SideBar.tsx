import React, { useEffect } from 'react';
import { Image, Pressable, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import {
  Award,
  BookOpen,
  CalendarDays,
  GraduationCap,
  House,
  NotebookPen,
  Plus,
  Settings,
  Users,
  type LucideIcon,
} from 'lucide-react-native';
import { CountBadge } from '@/components/CountBadge';
import { AnimatedLogo } from '@/components/AnimatedLogo';
import { RowView, T } from '@/components/ui';
import { useCommunities } from '@/lib/communityQueries';
import { SPACE, useTheme } from '@/lib/theme';
import { useApp } from '@/lib/store';

export const SIDEBAR_WIDTH = 248;

const TABS: {
  href: '/today' | '/assignments' | '/lectures' | '/communities';
  label: string;
  Icon: LucideIcon;
  key: string;
}[] = [
  { href: '/today', label: 'Today', Icon: House, key: '1' },
  { href: '/assignments', label: 'Assignments', Icon: BookOpen, key: '2' },
  { href: '/lectures', label: 'Lectures', Icon: NotebookPen, key: '3' },
  { href: '/communities', label: 'Communities', Icon: Users, key: '4' },
];

const LINKS: {
  href: '/calendar' | '/courses' | '/grades' | '/settings';
  label: string;
  Icon: LucideIcon;
  key: string;
}[] = [
  { href: '/calendar', label: 'Calendar', Icon: CalendarDays, key: 'c' },
  { href: '/courses', label: 'Courses', Icon: GraduationCap, key: 'k' },
  { href: '/grades', label: 'Grades', Icon: Award, key: 'g' },
  { href: '/settings', label: 'Settings', Icon: Settings, key: ',' },
];

function NavRow({
  label,
  Icon,
  active,
  onPress,
  hint,
  badge,
}: {
  label: string;
  Icon: LucideIcon;
  active?: boolean;
  onPress: () => void;
  hint?: string;
  badge?: number;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!active }}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        height: SPACE.touch,
        borderRadius: SPACE.radiusButton,
        paddingHorizontal: 12,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        backgroundColor: active ? c.surface : hovered ? c.surface : 'transparent',
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Icon size={20} color={active ? c.text : c.muted} strokeWidth={active ? 2.3 : 2} />
      <T v="item" style={{ flex: 1, fontSize: 15 }} color={active ? c.text : c.muted}>
        {label}
      </T>
      {badge ? <CountBadge n={badge} small /> : null}
      {hint ? (
        <T v="small" tone="faint">
          {hint}
        </T>
      ) : null}
    </Pressable>
  );
}

/** True when a key press comes from a text field (shortcuts must not steal typing). */
function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
}

/**
 * Big-screen navigation: Duely's tabs as a left sidebar with labels, quick add on top, and the
 * screens the phone reaches from the avatar (Calendar, Courses, Settings) one click away.
 * It stays beside every screen, not only the tabs. Keyboard: N quick add, 1–4 tabs, C calendar,
 * K courses, G grades, E export, comma settings.
 */
export function SideBar() {
  const { c, scheme } = useTheme();
  const pathname = usePathname();
  const user = useApp((s) => s.user);
  const communities = useCommunities();
  const unread = (communities.data ?? []).reduce((n, x) => n + (x.unread ?? 0), 0);
  // Detail screens count toward the section they belong to.
  const section = (href: string) =>
    pathname === href ||
    pathname.startsWith(`${href.replace(/s$/, '')}/`) ||
    pathname.startsWith(`${href}/`);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e)) return;
      const k = e.key.toLowerCase();
      if (k === 'n') {
        e.preventDefault();
        router.push('/quick-add');
        return;
      }
      const tab = TABS.find((t) => t.key === k);
      if (tab) return router.navigate(tab.href);
      const link = LINKS.find((l) => l.key === k);
      if (link) router.push(link.href);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <View
      nativeID="duely-sidebar"
      style={{
        width: SIDEBAR_WIDTH,
        height: '100%',
        backgroundColor: c.bg,
        borderRightWidth: 1,
        borderRightColor: c.border,
        paddingHorizontal: 16,
        paddingTop: 32,
        paddingBottom: 24,
      }}
    >
      <View style={{ paddingHorizontal: 12, marginBottom: 32 }}>
        <AnimatedLogo width={104} dark={scheme === 'dark'} />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Quick add"
        onPress={() => router.push('/quick-add')}
        style={({ pressed }) => ({
          height: SPACE.touch,
          borderRadius: SPACE.radiusPill,
          backgroundColor: c.primaryBg,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          marginBottom: 24,
          opacity: pressed ? 0.85 : 1,
        })}
      >
        <Plus size={18} color={c.primaryText} strokeWidth={2.2} />
        <T v="item" style={{ fontSize: 15 }} color={c.primaryText}>
          Quick add
        </T>
        <T v="small" color={c.primaryText} style={{ opacity: 0.6 }}>
          N
        </T>
      </Pressable>
      <View style={{ gap: 4 }}>
        {TABS.map((t) => (
          <NavRow
            key={t.href}
            label={t.label}
            Icon={t.Icon}
            hint={t.key}
            active={section(t.href)}
            badge={t.href === '/communities' ? unread : undefined}
            onPress={() => router.navigate(t.href)}
          />
        ))}
      </View>
      <View
        style={{ height: 1, backgroundColor: c.border, marginVertical: 20, marginHorizontal: 12 }}
      />
      <View style={{ gap: 4 }}>
        {LINKS.map((l) => (
          <NavRow
            key={l.href}
            label={l.label}
            Icon={l.Icon}
            hint={l.key.toUpperCase()}
            active={section(l.href)}
            onPress={() => router.navigate(l.href)}
          />
        ))}
      </View>
      <View style={{ flex: 1 }} />
      {user ? (
        <RowView gap={12} style={{ paddingHorizontal: 12 }}>
          <View
            style={{
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: c.surfaceButton,
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
            }}
          >
            {user.avatarUrl ? (
              <Image source={{ uri: user.avatarUrl }} style={{ width: 32, height: 32 }} />
            ) : (
              <T v="small">{user.name.slice(0, 1)}</T>
            )}
          </View>
          <View style={{ flex: 1 }}>
            <T v="small" numberOfLines={1}>
              {user.name}
            </T>
            <T v="small" tone="faint" numberOfLines={1}>
              {user.email}
            </T>
          </View>
        </RowView>
      ) : null}
    </View>
  );
}
