import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { agentWatch, killTerminal, type Session, type Subagent, type Terminal } from "../shared/contracts";
import { elapsed, exitLabel, statusColor, type Theme, useConfirm } from "./format";

export type AgentState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "disconnected" }
  | { status: "ready"; sessions: Session[]; terminals: Terminal[]; subagents: Subagent[] };

/** Live sessions, terminals and subagents of one pi agent. */
export function useAgentState(agentId: string): AgentState {
  const [state, setState] = useState<AgentState>({ status: "loading" });
  const subscription = useSubscription(agentWatch, { agentId }, (event) => {
    setState(
      event.connected
        ? {
            status: "ready",
            sessions: event.sessions,
            terminals: event.terminals,
            subagents: event.subagents,
          }
        : { status: "disconnected" },
    );
  });
  if (subscription.status === "error") return { status: "error", message: subscription.error.message };
  return state;
}

export function useKill(agentId: string) {
  const kill = useRpc(killTerminal);
  const toast = useToast();
  return useCallback(
    (terminal: Terminal) => {
      kill({ agentId, key: terminal.key }).then(
        () => toast.show(`Killing ${terminal.title}…`),
        (error: unknown) => toast.error(error instanceof Error ? error.message : String(error)),
      );
    },
    [agentId, kill, toast],
  );
}

/** Terminals grouped by session, main session first, newest terminal first. */
export function groupBySession(sessions: Session[], terminals: Terminal[]) {
  return sessions
    .map((session) => ({
      session,
      terminals: terminals
        .filter((t) => t.sessionId === session.sessionId)
        .sort((a, b) => b.createdAt - a.createdAt),
    }))
    .filter((group) => group.terminals.length > 0);
}

export function StatusDot({ terminal, theme }: { terminal: Terminal; theme: Theme }) {
  return (
    <View
      style={{
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: statusColor(terminal, theme),
      }}
    />
  );
}

export function KillButton({
  terminal,
  theme,
  onKill,
  confirm,
}: {
  terminal: Terminal;
  theme: Theme;
  onKill: (t: Terminal) => void;
  confirm: ReturnType<typeof useConfirm>;
}) {
  if (terminal.status !== "running") return null;
  const armed = confirm.armed === terminal.key;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={armed ? `Confirm kill ${terminal.title}` : `Kill ${terminal.title}`}
      onPress={() => confirm.press(terminal.key, () => onKill(terminal))}
      style={{
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.statusDanger,
        backgroundColor: armed ? theme.colors.statusDanger : "transparent",
      }}
    >
      <Text
        style={{
          color: armed ? theme.colors.surface0 : theme.colors.statusDanger,
          fontSize: 12,
          fontWeight: "600",
        }}
      >
        {armed ? "Confirm" : "Kill"}
      </Text>
    </Pressable>
  );
}

export function TerminalRow({
  terminal,
  theme,
  now,
  selected,
  onPress,
  onKill,
  confirm,
}: {
  terminal: Terminal;
  theme: Theme;
  now: number;
  selected?: boolean;
  onPress: () => void;
  onKill: (t: Terminal) => void;
  confirm: ReturnType<typeof useConfirm>;
}) {
  const status =
    terminal.status === "running"
      ? `running · ${elapsed(terminal, now)}`
      : `${exitLabel(terminal)} · ${elapsed(terminal, now)}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${terminal.title}, ${status}`}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: selected ? theme.colors.surface2 : "transparent",
      }}
    >
      <StatusDot terminal={terminal} theme={theme} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>
          {terminal.title}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {terminal.id} · {status}
        </Text>
      </View>
      <KillButton terminal={terminal} theme={theme} onKill={onKill} confirm={confirm} />
    </Pressable>
  );
}

export function SectionHeader({ label, theme, onPress }: { label: string; theme: Theme; onPress?: () => void }) {
  const text = (
    <Text
      style={{
        color: theme.colors.foregroundMuted,
        fontSize: 11,
        fontWeight: "600",
        textTransform: "uppercase",
        letterSpacing: 0.5,
        paddingHorizontal: 12,
        paddingTop: 12,
        paddingBottom: 4,
      }}
    >
      {label}
      {onPress ? " ›" : ""}
    </Text>
  );
  if (!onPress) return text;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Open ${label}`} onPress={onPress}>
      {text}
    </Pressable>
  );
}

export function EmptyState({ theme, title, body }: { theme: Theme; title: string; body?: string }) {
  return (
    <View style={{ padding: 24, gap: 6, alignItems: "center" }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "600", textAlign: "center" }}>
        {title}
      </Text>
      {body ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, textAlign: "center" }}>{body}</Text>
      ) : null}
    </View>
  );
}

export function describeState(state: Exclude<AgentState, { status: "ready" }>) {
  switch (state.status) {
    case "loading":
      return { title: "Connecting…" };
    case "error":
      return { title: "Could not load terminals", body: state.message };
    case "disconnected":
      return {
        title: "No pi bridge for this agent",
        body: "Background terminals and subagents show up here for pi agents that load the Paseo bridge extension (paseo/pi-extension).",
      };
  }
}
