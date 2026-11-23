import { type PluginAgentPanelProps, type PluginClientContext, useTabState } from "@getpaseo/plugin/client";
import { copyText, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import type { Stream, Terminal } from "../shared/contracts";
import {
  elapsed,
  exitLabel,
  formatBytes,
  MONO,
  requestSelection,
  statusColor,
  SUBAGENTS_PANEL,
  takeSelection,
  TERMINALS_PANEL,
  type Theme,
  useConfirm,
  useNow,
} from "./format";
import { OutputView } from "./output-view";
import {
  describeState,
  EmptyState,
  groupBySession,
  KillButton,
  SectionHeader,
  TerminalRow,
  useKill,
  useAgentState,
} from "./terminals";

const tabSchema = z.object({
  selected: z.string().nullable(),
  stream: z.enum(["stdout", "stderr"]),
});
type TabState = z.output<typeof tabSchema>;
const DEFAULT_TAB: TabState = { selected: null, stream: "stdout" };

export function makeTerminalsPanel(client: PluginClientContext) {
  return function Panel(props: PluginAgentPanelProps) {
    return <TerminalsPanel {...props} client={client} />;
  };
}

function TerminalsPanel({
  theme,
  layout,
  params,
  tab,
  revision,
  workspaceId,
  client,
}: PluginAgentPanelProps & { client: PluginClientContext }) {
  const agentId = params.agentId;
  const state = useAgentState(agentId);
  const [tabState, setTabState] = useTabState(tab, tabSchema, DEFAULT_TAB);
  const confirm = useConfirm();
  const kill = useKill(agentId);
  const terminals = state.status === "ready" ? state.terminals : [];
  const now = useNow(terminals.some((t) => t.status === "running"));

  // A pill popover can ask the panel to open on a specific terminal.
  useEffect(() => {
    const requested = takeSelection(TERMINALS_PANEL, agentId);
    if (!requested) return;
    setTabState({ ...tabState, selected: requested });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, revision]);

  const groups = useMemo(
    () => (state.status === "ready" ? groupBySession(state.sessions, state.terminals) : []),
    [state],
  );
  const selected = terminals.find((t) => t.key === tabState.selected);
  // Wide layouts always show a detail: fall back to the newest running (or newest) terminal.
  const fallback = layout.compact
    ? undefined
    : (groups.flatMap((g) => g.terminals).find((t) => t.status === "running") ?? groups[0]?.terminals[0]);
  const shown = selected ?? fallback;

  const root = { flex: 1, backgroundColor: theme.colors.surface0 };

  if (state.status !== "ready") {
    return (
      <View style={[root, { justifyContent: "center" }]}>
        <EmptyState theme={theme} {...describeState(state)} />
      </View>
    );
  }
  if (terminals.length === 0) {
    return (
      <View style={[root, { justifyContent: "center" }]}>
        <EmptyState
          theme={theme}
          title="No background terminals"
          body="The agent starts them with bg_start. They appear here live."
        />
      </View>
    );
  }

  const listView = (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 8 }}>
      {groups.map(({ session, terminals: items }) => (
        <View key={session.sessionId}>
          {groups.length > 1 || session.kind !== "main" ? (
            <SectionHeader
              label={session.label}
              theme={theme}
              onPress={
                session.subagentKey
                  ? () => {
                      requestSelection(SUBAGENTS_PANEL, agentId, session.subagentKey!);
                      client.openPanel(SUBAGENTS_PANEL, { workspaceId, agentId });
                    }
                  : undefined
              }
            />
          ) : null}
          {items.map((terminal) => (
            <TerminalRow
              key={terminal.key}
              terminal={terminal}
              theme={theme}
              now={now}
              selected={terminal.key === shown?.key}
              onPress={() => setTabState({ ...tabState, selected: terminal.key })}
              onKill={kill}
              confirm={confirm}
            />
          ))}
        </View>
      ))}
    </ScrollView>
  );

  const detail = shown ? (
    <Detail
      key={shown.key}
      agentId={agentId}
      terminal={shown}
      stream={tabState.stream}
      onStream={(stream) => setTabState({ ...tabState, selected: shown.key, stream })}
      onBack={layout.compact ? () => setTabState({ ...tabState, selected: null }) : undefined}
      theme={theme}
      compact={layout.compact}
      now={now}
      onKill={kill}
      confirm={confirm}
    />
  ) : null;

  if (layout.compact) return <View style={root}>{detail ?? listView}</View>;

  return (
    <View style={[root, { flexDirection: "row" }]}>
      <View style={{ width: 300, borderRightWidth: 1, borderRightColor: theme.colors.border }}>{listView}</View>
      <View style={{ flex: 1, minWidth: 0 }}>{detail}</View>
    </View>
  );
}

function Detail({
  agentId,
  terminal,
  stream,
  onStream,
  onBack,
  theme,
  compact,
  now,
  onKill,
  confirm,
}: {
  agentId: string;
  terminal: Terminal;
  stream: Stream;
  onStream: (stream: Stream) => void;
  onBack?: () => void;
  theme: Theme;
  compact: boolean;
  now: number;
  onKill: (t: Terminal) => void;
  confirm: ReturnType<typeof useConfirm>;
}) {
  const toast = useToast();
  const copy = (label: string, text: string) =>
    copyText(text).then(
      () => toast.show(`Copied ${label}`),
      () => toast.error("Copy failed"),
    );
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  const spillPath = terminal[stream].spillPath;

  return (
    <View style={{ flex: 1, padding: compact ? 10 : 16, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {onBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Back to terminals" onPress={onBack} hitSlop={8}>
            <Text style={{ color: theme.colors.accent, fontSize: 15 }}>‹ Back</Text>
          </Pressable>
        ) : null}
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: 16, fontWeight: "600" }}>
          {terminal.title}
        </Text>
        <Text style={{ color: statusColor(terminal, theme), fontSize: 13, fontWeight: "600" }}>
          {exitLabel(terminal)} · {elapsed(terminal, now)}
        </Text>
        <KillButton terminal={terminal} theme={theme} onKill={onKill} confirm={confirm} />
      </View>

      <Pressable accessibilityRole="button" accessibilityLabel="Copy command" onPress={() => copy("command", terminal.command)}>
        <Text
          numberOfLines={3}
          selectable
          style={{
            color: theme.colors.foreground,
            fontFamily: MONO,
            fontSize: 12,
            backgroundColor: theme.colors.surface1,
            padding: 8,
            borderRadius: 6,
          }}
        >
          $ {terminal.command}
        </Text>
      </Pressable>
      <Text style={muted} numberOfLines={2}>
        {terminal.id}
        {terminal.pid ? ` · pid ${terminal.pid}` : ""} · {terminal.cwd}
      </Text>
      {terminal.errorText ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{terminal.errorText}</Text>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {(["stdout", "stderr"] as const).map((name) => {
          const active = name === stream;
          return (
            <Pressable
              key={name}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => onStream(name)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 6,
                backgroundColor: active ? theme.colors.surface2 : "transparent",
              }}
            >
              <Text style={{ color: active ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 12 }}>
                {name} · {formatBytes(terminal[name].totalBytes)}
              </Text>
            </Pressable>
          );
        })}
        <View style={{ flex: 1 }} />
        {spillPath ? (
          <Pressable accessibilityRole="button" onPress={() => copy("log path", spillPath)}>
            <Text style={{ color: theme.colors.accent, fontSize: 12 }}>Copy log path</Text>
          </Pressable>
        ) : null}
      </View>

      <OutputView
        key={`${terminal.key}:${stream}`}
        agentId={agentId}
        terminalKey={terminal.key}
        stream={stream}
        theme={theme}
        compact={compact}
      />
    </View>
  );
}
