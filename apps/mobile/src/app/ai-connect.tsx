import React, { useState } from 'react';
import { Platform, Switch, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { formatShortDate } from '@duely/shared';
import { Card, Gap, Screen, SmallButton, T } from '@/components/ui';
import { MCP_URL, useAiConnections, useDisconnectAi, useSetAiCanWrite } from '@/lib/aiConnect';
import { ask, notify } from '@/lib/dialog';
import { useApp, useTz } from '@/lib/store';
import { useTheme } from '@/lib/theme';

/**
 * Settings → Connect your AI: the one address to paste into Claude or ChatGPT, short steps for each,
 * and the AI apps already connected (with a switch to let each one add things, and Disconnect).
 */
const STEPS: { app: string; steps: string[]; note?: string }[] = [
  {
    app: 'Claude',
    steps: [
      'In Claude, open Customize, then Connectors.',
      'Tap Add custom connector, name it Duely and paste the address.',
      'Tap Add, then Connect, and allow Duely when it asks.',
    ],
    note: 'Works on every Claude plan. The free plan has room for one custom connector.',
  },
  {
    app: 'ChatGPT',
    steps: [
      'On chatgpt.com in a browser, open Plugins and tap +, then Add custom MCP server.',
      'Name it Duely, paste the address and pick OAuth for sign-in.',
      'Create it, install it, and allow Duely when it asks.',
    ],
    note: "Custom servers are a ChatGPT beta feature, so your plan may not show them yet.",
  },
];

const ASK = ['What do I have tomorrow?', 'Which assignments are due this week?', 'What do I need in the PL/SQL final to get 17?', 'Summarise my notes on cursors.'];

export default function AiConnect() {
  const { c } = useTheme();
  const tz = useTz();
  const online = useApp((s) => s.online);
  const conns = useAiConnections();
  const disconnect = useDisconnectAi();
  const setCanWrite = useSetAiCanWrite();
  const [copied, setCopied] = useState(false);

  return (
    <Screen back onRefresh={() => conns.refetch()}>
      <T v="display">Connect your AI</T>
      <Gap h={8} />
      <T tone="muted">Ask Claude or ChatGPT about your classes, assignments, exams, marks and notes. It can only read your Duely, unless you let it add things below.</T>
      <Gap h={24} />
      <Card>
        <T v="meta" tone="muted">
          Duely's address
        </T>
        <Gap h={6} />
        <T selectable style={{ fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) }}>
          {MCP_URL}
        </T>
        <Gap h={12} />
        <View style={{ flexDirection: 'row' }}>
          <SmallButton
            tone="primary"
            title={copied ? 'Copied' : 'Copy address'}
            onPress={() => {
              void Clipboard.setStringAsync(MCP_URL).then(() => setCopied(true));
            }}
          />
        </View>
      </Card>
      <Gap h={24} />
      {STEPS.map((s) => (
        <View key={s.app} style={{ marginBottom: 24 }}>
          <T v="title">{s.app}</T>
          <Gap h={6} />
          {s.steps.map((step, i) => (
            <T key={step} style={{ paddingVertical: 3 }}>
              {i + 1}. {step}
            </T>
          ))}
          {s.note ? (
            <T v="small" tone="muted" style={{ marginTop: 6 }}>
              {s.note}
            </T>
          ) : null}
        </View>
      ))}
      <T v="title">Try asking</T>
      <Gap h={6} />
      {ASK.map((q) => (
        <T key={q} tone="muted" style={{ paddingVertical: 3 }}>
          “{q}”
        </T>
      ))}
      <Gap h={28} />
      <T v="title">Connected</T>
      <Gap h={6} />
      {!online ? (
        <T tone="muted">You're offline.</T>
      ) : conns.isLoading ? (
        <T tone="muted">Loading…</T>
      ) : !conns.data?.length ? (
        <T tone="muted">No AI app is connected yet.</T>
      ) : (
        conns.data.map((x) => (
          <View key={x.id} style={{ paddingVertical: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flexShrink: 1 }}>
                <T>{x.name}</T>
                <T v="small" tone="muted">
                  Connected {formatShortDate(x.createdAt, tz)}
                  {x.lastUsedAt ? ` · last used ${formatShortDate(x.lastUsedAt, tz)}` : ''}
                </T>
              </View>
              <SmallButton
                title="Disconnect"
                onPress={async () => {
                  if (!(await ask(`Disconnect ${x.name}?`, 'It stops reading your Duely right away. You can connect it again later.', 'Disconnect', true))) return;
                  await disconnect(x.id).catch(() => notify('Disconnect', "Duely couldn't reach the server. Try again."));
                }}
              />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingTop: 12 }}>
              <View style={{ flexShrink: 1 }}>
                <T>Let {x.name} add things</T>
                <T v="small" tone="muted">
                  Assignments, exams, marks and lecture notes, and marking assignments done. It's told to ask you before each one. Don't pick "always allow" for "Save to Duely" in {x.name}.
                </T>
              </View>
              <Switch
                value={!!x.canWrite}
                onValueChange={(v) => {
                  void setCanWrite(x.id, v).catch(() => notify(`Let ${x.name} add things`, "Duely couldn't reach the server. Try again."));
                }}
                trackColor={{ true: c.text, false: c.surfaceButton }}
                thumbColor={c.bg}
                accessibilityLabel={`Let ${x.name} add things`}
              />
            </View>
          </View>
        ))
      )}
    </Screen>
  );
}
