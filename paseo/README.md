# Paseo integration (pi bridge)

When Paseo runs pi, it starts it in RPC mode, where pi's TUI overlays (`/ps`, `/subagents`)
don't work. This folder brings background terminals into Paseo's UI: a terminals panel, a
composer pill, `/ps`, and a Command Center entry. It shows live, ANSI-colored output and has
a kill button, with the same behavior as `x` in the TUI `/ps`.

```
pi process (PASEO_AGENT_ID set by Paseo)
  background-terminals ──publish──▶ extensions/shared/live-registry.ts (in-process, generic)
                                          │ read
  paseo/pi-extension (hub) ◀──────────────┘
      unix socket ~/.pi/agent/run/paseo/<agentId>.sock (JSONL, protocol in src/protocol.ts)
                                          │
Paseo daemon: paseo/plugin server (subscriptions + RPCs)
Paseo app:    paseo/plugin client (panel, pill, /ps, ⌘K item)
```

- `pi-extension/` is the pi side. It does nothing unless `PASEO_AGENT_ID` is set. One hub
  serves the main session and in-process subagent sessions, which appear as separate groups.
  If another pi process (for example one the agent started from bash) finds a live socket,
  it leaves it alone. The socket file is removed when pi exits.
- `plugin/` is the Paseo plugin `pi-bridge`. It finds pi agents by their socket file, so it
  needs no configuration.

## Setup on a machine with Paseo

1. Load the pi side. Add this to the gitignored, per-machine `~/.pi/agent/settings.json`:
   ```json
   "extensions": ["./paseo/pi-extension"]
   ```
2. Install the plugin. Plugins must be enabled in Paseo (`pluginsEnabled: true`).
   ```bash
   cd ~/.pi/agent/paseo/plugin && npm install
   paseo plugin install ~/.pi/agent/paseo/plugin      # id: pi-bridge
   ```
3. Running pi agents pick up the change the next time they start or reload. The plugin
   reloads with `paseo plugin reload pi-bridge`.

Machines without Paseo need nothing. Leave the settings entry out, or keep it: it does
nothing there.

## Development

```bash
node --test --experimental-strip-types paseo/pi-extension/hub.test.ts   # from ~/.pi/agent
npx tsc --noEmit -p paseo/pi-extension
cd paseo/plugin && npm run typecheck && npm test && paseo plugin reload pi-bridge
```

The wire types live twice: in `pi-extension/src/protocol.ts` and as zod schemas in
`plugin/shared/contracts.ts`, because a plugin can't import outside its own folder. Bump
`PROTOCOL` on both sides for any incompatible change.

`plugin/package.json` pins `@getpaseo/plugin` 0.17.1 for type checking only, because
`min-release-age` in `~/.npmrc` held back 0.17.3. Paseo supplies the runtime.

## Removing it

1. `paseo plugin remove pi-bridge`
2. Remove `./paseo/pi-extension` from `settings.json` `extensions`.
3. Delete `paseo/`.

`extensions/shared/live-registry.ts` and the `publishView` hook in
`extensions/background-terminals/index.ts` are generic and contain nothing specific to
Paseo, so they can stay.

## Next

- Subagents: publish the subagents read model to the live registry. Add list, transcript
  tail, cancel, and send in the plugin, and use subagent titles as session labels.
- Possibly "follow in a Paseo terminal" (`tail -f` of the log file), if the SDK can open
  terminals.
