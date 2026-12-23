// Web stand-in for react-native-keyboard-controller: browsers handle the keyboard themselves.
import React from 'react';
import { KeyboardAvoidingView as RNKeyboardAvoidingView, ScrollView, View, type ScrollViewProps, type ViewProps } from 'react-native';

export function KeyboardProvider({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
export const KeyboardAvoidingView = RNKeyboardAvoidingView;
export function KeyboardAwareScrollView({ bottomOffset: _b, ...props }: ScrollViewProps & { bottomOffset?: number }) {
  return <ScrollView {...props} />;
}
export function KeyboardStickyView({ offset: _o, ...props }: ViewProps & { offset?: unknown }) {
  return <View {...props} />;
}
