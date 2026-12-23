// Web stand-in for react-native-android-widget: home-screen widgets exist only on Android.
import type { ReactNode } from 'react';

export type WidgetTaskHandlerProps = { widgetInfo: { widgetName: string }; widgetAction: string; renderWidget: (w: unknown) => void };
export const FlexWidget = (_: { children?: ReactNode } & Record<string, unknown>) => null;
export const TextWidget = (_: Record<string, unknown>) => null;
export function registerWidgetTaskHandler(_: unknown): void {}
export async function requestWidgetUpdate(_: unknown): Promise<void> {}
