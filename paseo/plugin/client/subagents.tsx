import { useRpc } from "@getpaseo/plugin/client";
import { TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { type Subagent, subagentAbort, subagentByTheWay, subagentSend } from "../shared/contracts";
import { formatDuration, formatTokens, percent, type Theme, useConfirm } from "./format";

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function subagentStatusColor(sub: Pick<Subagent, "status">, theme: Theme) {
  if (sub.status === "running") return theme.colors.statusWarning;
  if (sub.status === "error") return theme.colors.statusDanger;
  return theme.colors.statusSuccess;
}

export function subagentStatusLabel(sub: Subagent, now: number) {
  const time = formatDuration((sub.settledAt ?? now) - sub.createdAt);
  return `${sub.status} · ${time}`;
}

/** "pi · claude-opus · 42k (21%)" */
export function subagentMeta(sub: Subagent) {
  const tokens = formatTokens(sub.tokens);
  const share = percent(sub.tokens, sub.contextWindow);
  return [sub.backend, sub.modelLabel, tokens ? `${tokens}${share ? ` (${share})` : ""} tokens` : undefined]
    .filter(Boolean)
    .join(" · ");
}

export function useSubagentActions(agentId: string) {
  const send = useRpc(subagentSend);
  const abort = useRpc(subagentAbort);
  const btw = useRpc(subagentByTheWay);
  const toast = useToast();
  return {
    send: useCallback(
      async (sub: Subagent, text: string) => {
        try {
          await send({ agentId, key: sub.key, text });
          return true;
        } catch (error) {
          toast.error(errorMessage(error));
          return false;
        }
      },
      [agentId, send, toast],
    ),
    abort: useCallback(
      (sub: Subagent) => {
        abort({ agentId, key: sub.key }).then(
          () => toast.show(`Cancelling ${sub.title}…`),
          (error: unknown) => toast.error(errorMessage(error)),
        );
      },
      [agentId, abort, toast],
    ),
    /** Resolves to the new subagent key, or undefined on failure. */
    btw: useCallback(
      async (prompt: string) => {
        try {
          return (await btw({ agentId, prompt })).key;
        } catch (error) {
          toast.error(errorMessage(error));
          return undefined;
        }
      },
      [agentId, btw, toast],
    ),
  };
}

export function CancelButton({
  sub,
  theme,
  onCancel,
  confirm,
}: {
  sub: Subagent;
  theme: Theme;
  onCancel: (sub: Subagent) => void;
  confirm: ReturnType<typeof useConfirm>;
}) {
  if (sub.status !== "running") return null;
  const armed = confirm.armed === sub.key;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={armed ? `Confirm cancel ${sub.title}` : `Cancel ${sub.title}`}
      onPress={() => confirm.press(sub.key, () => onCancel(sub))}
      style={{
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.statusDanger,
        backgroundColor: armed ? theme.colors.statusDanger : "transparent",
      }}
    >
      <Text style={{ color: armed ? theme.colors.surface0 : theme.colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
        {armed ? "Confirm" : "Cancel"}
      </Text>
    </Pressable>
  );
}

export function SubagentRow({
  sub,
  theme,
  now,
  selected,
  onPress,
  onCancel,
  confirm,
}: {
  sub: Subagent;
  theme: Theme;
  now: number;
  selected?: boolean;
  onPress: () => void;
  onCancel: (sub: Subagent) => void;
  confirm: ReturnType<typeof useConfirm>;
}) {
  const status = subagentStatusLabel(sub, now);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${sub.title}, ${status}`}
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
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: subagentStatusColor(sub, theme) }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>
          {sub.title}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {sub.id} · {sub.backend}
          {sub.modelLabel ? ` · ${sub.modelLabel}` : ""} · {status}
          {sub.queued > 0 ? ` · ${sub.queued} queued` : ""}
        </Text>
        {sub.activity ? (
          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontStyle: "italic" }}>
            {sub.activity}
          </Text>
        ) : sub.status === "error" && sub.errorText ? (
          <Text numberOfLines={1} style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {sub.errorText}
          </Text>
        ) : null}
      </View>
      <CancelButton sub={sub} theme={theme} onCancel={onCancel} confirm={confirm} />
    </Pressable>
  );
}

/** Single text field with a submit button; clears on success. */
export function PromptInput({
  theme,
  placeholder,
  submitLabel,
  onSubmit,
  multiline,
}: {
  theme: Theme;
  placeholder: string;
  submitLabel: string;
  onSubmit: (text: string) => Promise<boolean>;
  multiline?: boolean;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      if (await onSubmit(value)) setText("");
    } finally {
      setBusy(false);
    }
  };
  const canSubmit = text.trim().length > 0 && !busy;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        multiline={multiline}
        blurOnSubmit={!multiline}
        onSubmitEditing={multiline ? undefined : submit}
        onKeyPress={(event) => {
          // Desktop: Enter sends, Shift+Enter inserts a newline.
          const native = event.nativeEvent as { key: string; shiftKey?: boolean };
          if (multiline && native.key === "Enter" && !native.shiftKey) {
            (event as { preventDefault?: () => void }).preventDefault?.();
            void submit();
          }
        }}
        style={{
          flex: 1,
          minHeight: 36,
          maxHeight: 160,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          color: theme.colors.foreground,
          fontSize: 14,
        }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={submitLabel}
        disabled={!canSubmit}
        onPress={submit}
        style={{
          paddingHorizontal: 12,
          height: 36,
          justifyContent: "center",
          borderRadius: 8,
          backgroundColor: theme.colors.accent,
          opacity: canSubmit ? 1 : 0.5,
        }}
      >
        <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>
          {busy ? "…" : submitLabel}
        </Text>
      </Pressable>
    </View>
  );
}
