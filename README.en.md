# DSH Session Conductor

> **dsh-session-conductor** — let one DSH session conduct other real DSH sessions.

Turns "open more windows, copy the task, paste the result back" into nine tools an agent can call directly:
**discover → create → dispatch → wait → read → steer/cancel/broadcast → permission presets**.

A Cordis host plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). MIT licensed.

---

## Why

Every DSH session has its own context and token stream. Parallel work usually means a human opening several
windows, pasting tasks in, waiting, and copying results back. This plugin hands that loop to an orchestrator
session: it creates workers, dispatches tasks, waits for replies, reads their output, and summarizes.

## Tools

| Tool | What it does |
|---|---|
| `session_list` | List live sessions this runtime holds (id / cwd / title / last turn / open). Read-only. |
| `session_create` | Create a new ordinary session in a chosen working directory, optional title, optional initial task, optional wait. |
| `session_send` | Deliver a user message into another session (prefixed with a `[cross-session message · from <id>]` header), optional `wait`. |
| `session_read` | Read the latest turns of a session (live or cold). |
| `session_wait` | Wait for the next completed turn and return it (`afterTurn` supported). |
| `session_cancel` | Cancel the target's running turn (queued work is kept). |
| `session_steer` | Inject a message into the target's running turn (steer, not queue). |
| `session_broadcast` | Send one message to several sessions, optionally waiting for every reply. |
| `session_permission` | Inspect the preset catalog, read a session's current permission preset, or apply one. |

## In-transcript UI (v1.3)

The bundle ships a Web client half: conductor tool calls render as cards instead of raw JSON.

- `session_list` → session table (title / cwd / permission preset / last turn / running dot)
- `session_send` / `session_read` / `session_wait` / `session_steer` → reply cards (target, sender header, prompt and reply, `resultFile` summary)
- `session_create` → new-session card (id / title / permission preset / first reply)
- `session_broadcast` → per-target send and reply results
- `session_permission` → preset badges (current / default / available)

The plugin page and marketplace entry also get a proper façade: `icon.svg`, localized `locale` metadata, and `docs/DETAIL*` documents with a preview image.

Cross-session headers follow the target session's language: Chinese sessions get `【跨会话消息 · 来自会话 …】`, English ones get `[cross-session message · from session …]`.

Since v1.4 the composer dock also carries a "Conductor" pill: it shows the session count and how many are running; clicking it opens a live session list (title / cwd / running dot) with one-click open and a manual refresh.

## Example

```jsonc
session_create({
  "cwd": "D:\\work\\repo",
  "title": "worker: docs audit",
  "prompt": "Read-only audit of docs/; write findings to .tmp/workers/docs-audit.md; do not touch other files."
})
// then
session_send({ "sessionId": "session-xxxxxxxx", "text": "Also count words per document.", "wait": true })
// or split a long task
session_wait({ "sessionId": "session-xxxxxxxx", "afterTurn": 4, "timeoutMs": 300000 })
session_read({ "sessionId": "session-xxxxxxxx", "turns": 3 })
```

## Advanced usage (v1.1)

```jsonc
// correct a running turn mid-flight
session_steer({ "sessionId": "session-xxxxxxxx", "text": "Only touch docs, not code." })

// stop a stuck worker (queued work is kept)
session_cancel({ "sessionId": "session-xxxxxxxx" })

// fan out one task to several workers and collect every reply
session_broadcast({
  "sessionIds": ["session-a", "session-b", "session-c"],
  "text": "Read-only scan of your directory; write findings to reports/risk.md; reply DONE.",
  "wait": true,
  "timeoutMs": 300000
})

// result-file contract: the worker writes a file, the conductor returns its content
session_send({
  "sessionId": "session-xxxxxxxx",
  "text": "Write the audit to reports/audit.md, then reply DONE.",
  "wait": true,
  "resultFile": "reports/audit.md"
})
```

`resultFile` resolves relative paths against the target session's working directory; files above 256KB return
their size only.

## Permission presets (v1.2)

DSH bundles sandbox mode + approval policy into named **permission presets** (`workspace-write` + `ask`,
`danger-full-access` + `never`, …). New sessions normally take the global default. This plugin lets the
orchestrator decide **per creation / per session** instead of changing global settings:

```jsonc
// 1) match the caller (orchestrator) exactly — new worker inherits its approval policy
session_create({ "cwd": "D:\\work\\repo", "prompt": "…", "permissionPreset": "caller" })

// 2) choose by task risk
session_create({ "cwd": "…", "prompt": "…", "permissionPreset": "workspace-write" })
session_permission({ "preset": "danger-full-access" })                                // change the caller session
session_permission({ "sessionId": "session-xxxxxxxx", "preset": "workspace-write" })   // change a worker
session_permission({})                                                                // catalog + current preset
```

Recommended: default to `workspace-write`; raise to `danger-full-access` only when a worker genuinely needs a
shell or package installation, and state the allowed operations in the task message.

## Message semantics

- Delivered text arrives in the target as a **user message** (`source.kind = "user"`, `rpcId = "dsh-session-conductor-*"`),
  so the target agent treats it as a task.
- Each message is prefixed with `【跨会话消息 · 来自会话 <caller-id>】` so the target can tell it came from another session.
- Write scope, expected output and tool constraints belong in the message body.
- `session_send` only guarantees admission by default; use `wait: true` or `session_wait` for the reply.

## Install

Requires **DSH ≥ 0.2.2-rc.5**.

### From npm (recommended)

```bash
dsh plugin add @bolin001/dsh-session-conductor
```

Pin a version with `dsh plugin add @bolin001/dsh-session-conductor@1.4.1`. Restart DSH, or toggle the bundle off/on to hot-reload it.

### Local directory / link (development)

1. Put this repository anywhere, e.g. `D:/plugins/dsh-session-conductor`.
2. Register it in `~/.dsh/profiles/<profile>/package.json`: add
   `"@bolin001/dsh-session-conductor": "file:D:/plugins/dsh-session-conductor"` and append
   `@bolin001/dsh-session-conductor` to `dsh.profile.bundles`.
3. Link the directory into the profile's `node_modules/@bolin001/` (junction or symlink).
4. Restart DSH, or toggle the bundle off/on to hot-reload it.

### Install through a plugin index / marketplace

- **DSH native Discover tab** (experimental custom plugin indexes): enable "Custom plugin indexes" under Plugins →
  Experimental, then add an index source in Discover:

  ```
  https://raw.githubusercontent.com/bolin0759/dsh-session-conductor/main/plugin-market.json
  ```

  Search for "DSH Session Conductor" and install; the index follows the official `format: 1` and, since v1.4.1,
  installs the exact npm version.

- **Third-party marketplace DSH-Store** (dsh.store / dsh-store.cn): submission filed; once reviewed it can be found
  and installed from that catalog.

## How it works

| Capability | Implementation |
|---|---|
| Deliver | `ctx.sessionController.prompt(request, signal)` inside the host process — no HTTP, no port, no cookie |
| Create | `ctx.sessionController.create({ cwd, agentPreset })`, optional `rename` for the title |
| Wake a cold session | full session id + `resolveAgent` |
| Read | decompress `$DSH_HOME/sessions/<workspace>/<id>/session.v4.jsonl.zstd` first (multi-frame zstd), fall back to `$DSH_HOME/storages/session_projcache/` |
| Wait | poll the projection cache for `lastTurn` / `openStep`, then read full text from the log |
| Output | sanitized to lossless JSON (DSH rejects tool results containing `undefined`) |

**Compatibility**: DSH `0.2.2-rc.5` made the second argument of `SessionController.prompt(request, signal)` mandatory.
Plugins written for earlier builds fail with `Cannot read properties of undefined (reading 'throwIfAborted')`.
This plugin always passes a signal.

## Limits

- `session_list` only lists live sessions; use the full id to read cold ones.
- There is no approval step on cross-session messages: the target executes them as user tasks. State constraints explicitly.
- Concurrent writes to the same file by multiple workers will collide; serialize shared devices (adb, etc.).
- Waiting depends on how quickly turn state is persisted; timeouts return `code: "timeout"` (the message is not lost).
- Reading relies on DSH's current on-disk layout and may need adaptation across major DSH upgrades.
- The plugin can read every persisted session log on the machine; use it only in trusted environments.

## Roadmap

- [x] `session_cancel` — cancel the target's running turn (v1.1.0)
- [x] `session_steer` — steer an in-flight turn instead of queueing (v1.1.0)
- [x] `session_broadcast` — send one message to several workers (v1.1.0)
- [x] Result contract — workers write results to an agreed file (`resultFile`, v1.1.0)
- [x] Permission presets — inherit the caller preset or switch per task (`permissionPreset` / `session_permission`, v1.2.0)
- [x] In-transcript UI — tool result cards plus icon / locale / detail preview (v1.3.0)
- [x] Composer dock "Conductor" pill — session count, running count, live list, one-click open (v1.4.0)
- [ ] `session_fork` — fork a new worker from another session's history
- [ ] Configurable message header / sender provenance

## License

[MIT](LICENSE)
