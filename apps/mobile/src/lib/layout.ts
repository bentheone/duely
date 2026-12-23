import { Platform, useWindowDimensions } from 'react-native';

/** Big-screen layout (web and the desktop app): sidebar navigation and wider content. */
export const WIDE_MIN_WIDTH = 960;
export const WIDE_CONTENT_MAX = 960;

export function useWide(): boolean {
  const { width } = useWindowDimensions();
  return Platform.OS === 'web' && width >= WIDE_MIN_WIDTH;
}

/** Browsers draw a focus box around text fields; Duely's big fields are borderless by design. */
export const WEB_NO_OUTLINE = Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null;
