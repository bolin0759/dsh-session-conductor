/**
 * dsh-session-conductor — let one DSH session conduct other real DSH sessions.
 *
 * A Cordis host plugin for DeepSeek Harness (DSH). Model-facing tools:
 *
 *   session_list    — list the live sessions this runtime holds (id / cwd / title / last turn / open)
 *   session_create  — create a new ordinary session in a chosen working directory (optional title,
 *                     initial task, and wait-for-reply)
 *   session_send    — deliver a user message into another session (optional wait for its reply)
 *   session_read    — read the latest turns of another session (works for cold sessions too)
 *   session_wait    — wait until the target session finishes its next completed turn
 *
 * Delivery goes through the host's `sessionController.prompt(request, signal)` seam — no HTTP,
 * no cookie, no port. Creation goes through `sessionController.create(...)` and reading/waiting
 * uses the host's durable projection cache with the zstd session log as a fallback, so cold
 * sessions can be read as well.
 *
 * Compatibility: DSH >= 0.2.2-rc.5 (that release made the AbortSignal argument of
 * `SessionController.prompt(request, signal)` mandatory).
 *
 * License: MIT. See README.md.
 */

import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import * as nodeZlib from 'node:zlib'

export const name = 'dsh-session-conductor'

/** Hard deps: without these the plugin has nothing to talk through. */
export const inject = ['tools', 'sessions', 'sessionController']

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const CACHE_DIR = join(DSH_HOME, 'storages', 'session_projcache', 'sessions')
const SESSIONS_DIR = join(DSH_HOME, 'sessions')
const SESSION_ID_RE = /^session-[0-9a-z-]{8,}$/i
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const LOG_PATH = process.env.DSH_SESSION_CONDUCTOR_LOG || ''

/** Optional breadcrumb log for local debugging (disabled unless the env var is set). */
function crumb(line) {
  if (!LOG_PATH) return
  try {
    appendFileSync(LOG_PATH, new Date().toISOString() + ' ' + line + '\n')
  } catch { /* ignore */ }
}

crumb('module imported (pid ' + String(process.pid) + ')')

const JSON_OUTPUT = {
  schema: { type: 'object' },
  render(_args, value) {
    return [{ type: 'text', text: JSON.stringify(value ?? null, null, 2) }]
  },
}

const fail = (code, message, extra) => ({
  ok: false,
  code,
  message,
  ...(extra === undefined ? {} : extra),
})

/** Deep-copy a value into lossless JSON (drops undefined object keys). */
function jsonSafe(value) {
  if (Array.isArray(value)) return value.map(jsonSafe)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) {
      const item = value[key]
      if (item === undefined) continue
      out[key] = jsonSafe(item)
    }
    return out
  }
  return value
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const clampInt = (value, min, max, fallback) => {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? Math.min(Math.max(n, min), max) : fallback
}

/** A JSON-safe projection of one Session (never throws). */
function sessionView(session, extra) {
  const view = {}
  try {
    if (typeof session?.id === 'string') view.id = session.id
  } catch { /* ignore */ }
  try {
    const cwd = session?.header?.cwd
    if (typeof cwd === 'string') view.cwd = cwd
  } catch { /* ignore */ }
  if (extra !== undefined && extra !== null) {
    try {
      if (typeof extra.title === 'string' && extra.title !== '') view.title = extra.title
      if (typeof extra.cwd === 'string' && view.cwd === undefined) view.cwd = extra.cwd
      if (typeof extra.preset === 'string' && extra.preset !== '') view.preset = extra.preset
      if (Number.isInteger(extra.lastTurn)) view.lastTurn = extra.lastTurn
      if (typeof extra.open === 'boolean') view.open = extra.open
    } catch { /* ignore */ }
  }
  return view
}

/** Resolve an id, an id prefix, or a unique title substring to one live session. */
function resolveSession(ctx, needle) {
  const store = ctx.sessions
  const want = String(needle ?? '').trim()
  if (!want) return { error: fail('invalid-request', 'sessionId is required') }

  let all = []
  try {
    all = typeof store?.list === 'function' ? store.list() : []
  } catch {
    all = []
  }

  try {
    if (typeof store?.get === 'function') {
      const exact = store.get(want)
      if (exact) return { session: exact }
    }
  } catch { /* fall through */ }

  const byPrefix = all.filter((session) => {
    try { return String(session.id).startsWith(want) } catch { return false }
  })
  if (byPrefix.length === 1) return { session: byPrefix[0] }
  if (byPrefix.length > 1) {
    return { error: fail('ambiguous', 'that id prefix matches more than one session', {
      candidates: byPrefix.slice(0, 20).map((session) => sessionView(session)),
    }) }
  }
  return { error: fail('session-not-found', 'no live session matches "' + want + '"', {
    candidates: all.slice(0, 50).map((session) => sessionView(session)),
  }) }
}

/** Normalize whatever the caller passed into a full session id, when possible. */
function resolveId(ctx, needle) {
  const want = String(needle ?? '').trim()
  if (!want) return { error: fail('invalid-request', 'sessionId is required') }
  if (SESSION_ID_RE.test(want)) return { id: want }
  const resolved = resolveSession(ctx, want)
  if (resolved.session !== undefined) return { id: String(resolved.session.id) }
  return { error: resolved.error }
}

// ---------------------------------------------------------------------------
// Durable read side: projection cache first, zstd session log as fallback.
// ---------------------------------------------------------------------------

/** Parse the host's persisted projection cache for one session. */
function cacheSummary(id) {
  if (!SESSION_ID_RE.test(id)) return null
  let raw
  try {
    raw = readFileSync(join(CACHE_DIR, id + '.json'), 'utf8')
  } catch {
    return null
  }
  let doc
  try {
    doc = JSON.parse(raw)
  } catch {
    return null // the writer may be mid-flush; caller retries / falls back to the log
  }
  const record = doc?.record
  const rows = record?.rows
  if (!rows) return null
  const outline = rows.turnOutline?.val ?? {}
  const stats = rows.sessionStats?.val ?? {}
  const identity = record?.identity ?? {}
  const turns = Array.isArray(outline.turns)
    ? outline.turns.map((turn) => ({
      turn: Number.isInteger(turn?.turn) ? turn.turn : null,
      seq: Number.isInteger(turn?.seq) ? turn.seq : null,
      prompt: String(turn?.prompt ?? ''),
      response: String(turn?.response ?? ''),
    }))
    : []
  const title = typeof rows.title?.val === 'string' ? rows.title.val : null
  const permission = rows.permissions?.val ?? {}
  const preset = typeof permission.preset === 'string' ? permission.preset : null
  return {
    id,
    title,
    preset,
    cwd: typeof identity.cwd === 'string' ? identity.cwd : undefined,
    turns,
    lastTurn: Number.isInteger(stats.lastTurn) ? stats.lastTurn : (turns.length > 0 ? turns[turns.length - 1].turn : 0),
    open: stats.openStep !== null && stats.openStep !== undefined,
  }
}

/** Locate one session's durable JSONL log (works for cold sessions too). */
function findSessionLog(id) {
  if (!SESSION_ID_RE.test(id)) return null
  let slugs = []
  try {
    slugs = readdirSync(SESSIONS_DIR)
  } catch {
    return null
  }
  for (const slug of slugs) {
    const candidate = join(SESSIONS_DIR, slug, id, 'session.v4.jsonl.zstd')
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** Decompress a multi-frame zstd stream into one Buffer (frames are concatenated). */
function decompressZstd(buf) {
  if (typeof nodeZlib.zstdDecompressSync !== 'function') return null
  const starts = []
  for (let i = 0; i + 4 <= buf.length; i += 1) {
    if (buf[i] === ZSTD_MAGIC[0] && buf[i + 1] === ZSTD_MAGIC[1] && buf[i + 2] === ZSTD_MAGIC[2] && buf[i + 3] === ZSTD_MAGIC[3]) {
      starts.push(i)
    }
  }
  if (starts.length === 0) return null
  const parts = []
  if (starts.length === 1) {
    try {
      parts.push(nodeZlib.zstdDecompressSync(buf))
    } catch {
      return null
    }
  } else {
    for (let k = 0; k < starts.length; k += 1) {
      const start = starts[k]
      const end = k + 1 < starts.length ? starts[k + 1] : buf.length
      try {
        parts.push(nodeZlib.zstdDecompressSync(buf.subarray(start, end)))
      } catch { /* partial trailing frame or false magic hit */ }
    }
  }
  return parts.length > 0 ? Buffer.concat(parts) : null
}

/** Build a turn summary from raw session events. */
function summaryFromEvents(events) {
  const turns = []
  let current = null
  let title = null
  let preset = null
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue
    if (event.type === 'turn/start') {
      current = {
        turn: Number.isInteger(event.data?.turn) ? event.data.turn : null,
        seq: Number.isInteger(event.seq) ? event.seq : null,
        prompt: '',
        response: '',
      }
      turns.push(current)
    } else if (event.type === 'user/message' && current !== null && event.data?.source?.kind === 'user') {
      const text = (event.data.content ?? [])
        .filter((block) => block?.type === 'text')
        .map((block) => block.text)
        .join('')
      if (!current.prompt) current.prompt = text
    } else if (event.type === 'assistant/message' && current !== null) {
      const text = (event.data?.message?.content ?? [])
        .filter((block) => block?.type === 'text')
        .map((block) => block.text)
        .join('')
      if (text) current.response = text
    } else if (event.type === 'turn/end') {
      if (current !== null && typeof event.data?.reason?.kind === 'string') current.reason = event.data.reason.kind
      current = null
    } else if (event.type === 'session/title' && typeof event.data?.title === 'string' && event.data.title !== '') {
      title = event.data.title
    } else if (event.type === 'permission/preset' && typeof event.data?.preset === 'string') {
      preset = event.data.preset
    }
  }
  const last = turns.length > 0 ? turns[turns.length - 1] : null
  return {
    title,
    preset,
    turns,
    lastTurn: last === null ? 0 : last.turn,
    open: current !== null,
  }
}

/** Read one session's latest state from the durable log. */
function logSummary(id) {
  const path = findSessionLog(id)
  if (path === null) return null
  let buf
  try {
    buf = readFileSync(path)
  } catch {
    return null
  }
  const decoded = decompressZstd(buf)
  if (decoded === null) return null
  const events = []
  for (const line of decoded.toString('utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      events.push(JSON.parse(trimmed))
    } catch { /* trailing partial line */ }
  }
  return summaryFromEvents(events)
}

/** Read one session's latest state (cache for polling, log for full text). */
async function readSessionInfo(id, options) {
  const preferLog = options?.preferLog === true
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (preferLog) {
      // The projection cache truncates prompts for display; the log keeps full text.
      const fromLog = logSummary(id)
      if (fromLog !== null) return { id, ...fromLog }
    }
    const cached = cacheSummary(id)
    if (cached !== null) return cached
    const fallback = logSummary(id)
    if (fallback !== null) return { id, ...fallback }
    await sleep(50)
  }
  return null
}

/** Wait until a turn numbered above `afterTurn` has finished; return that turn. */
async function waitForTurn(id, afterTurn, timeoutMs, pollMs, signal) {
  const deadline = Date.now() + Math.max(1000, timeoutMs)
  for (;;) {
    if (signal?.aborted) return { ok: false, code: 'aborted' }
    const info = await readSessionInfo(id)
    if (info !== null && info.lastTurn > afterTurn && info.open === false) {
      // Confirm closure against the durable log: the projection cache can lag an
      // in-flight turn and would otherwise report a stale "closed" state.
      const complete = await readSessionInfo(id, { preferLog: true })
      if (complete !== null && complete.open === false && complete.lastTurn >= info.lastTurn) {
        const turn = [...complete.turns].reverse().find((candidate) => candidate.turn === complete.lastTurn) ?? null
        return { ok: true, lastTurn: complete.lastTurn, turn }
      }
    }
    if (Date.now() >= deadline) {
      return { ok: false, code: 'timeout', lastTurn: info?.lastTurn ?? null, open: info?.open ?? null }
    }
    await sleep(pollMs)
  }
}

/** Race a prompt admission promise against a short budget. */
async function raceAdmission(admission) {
  return Promise.race([
    Promise.resolve(admission).then(
      () => ({ state: 'accepted' }),
      (error) => ({ state: 'rejected', error }),
    ),
    new Promise((resolve) => setTimeout(() => resolve({ state: 'pending' }), 8000)),
  ])
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/

/** Remove a conductor message header so it does not skew language detection. */
function stripConductorHeader(text) {
  return String(text ?? '')
    .replace(/^\s*【跨会话消息 · 来自会话 [^】]*】\s*/u, '')
    .replace(/^\s*【跨会话消息 · 来自另一个 DSH 会话】\s*/u, '')
    .replace(/^\s*\[cross-session message · from session [^\]]*\]\s*/u, '')
    .replace(/^\s*\[cross-session message · from another DSH session\]\s*/u, '')
    .trim()
}

/** Pick the message-header language from the latest human prompt of a session. */
function headerLanguageOf(info) {
  const turns = info !== null && info !== undefined && Array.isArray(info.turns) ? info.turns : []
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const raw = turns[i] !== null && typeof turns[i]?.prompt === 'string' ? turns[i].prompt : ''
    const prompt = stripConductorHeader(raw)
    if (prompt !== '') return CJK_RE.test(prompt) ? 'zh' : 'en'
  }
  return 'zh'
}

async function headerLanguageFor(ctx, sessionId) {
  // The projection cache truncates prompts for display, which would erase the
  // text after the sender header; the durable log keeps the full prompt.
  const info = await readSessionInfo(sessionId, { preferLog: true })
  return headerLanguageOf(info)
}

const messageHeader = (caller, language) => {
  if (language === 'en') {
    return caller !== null
      ? '[cross-session message · from session ' + caller + ']\n'
      : '[cross-session message · from another DSH session]\n'
  }
  return caller !== null
    ? '【跨会话消息 · 来自会话 ' + caller + '】\n'
    : '【跨会话消息 · 来自另一个 DSH 会话】\n'
}

/** Admit one message into another session through the host prompt seam. */
async function deliverPrompt(controller, sessionId, text, mode, signal, caller, language) {
  const requestId = 'dsh-session-conductor-' + Date.now().toString(36) + '-' +
    Math.random().toString(36).slice(2, 8)
  const admission = controller.prompt({
    requestId,
    sessionId,
    mode,
    content: [{ type: 'text', text: messageHeader(caller, language) + text }],
  }, signal)
  const outcome = await raceAdmission(admission)
  return { requestId, outcome }
}

/** Resolve the permission-presets host service (optional composition). */
function permissionService(ctx) {
  try {
    if (typeof ctx.get === 'function') return ctx.get('permissionPresets')
    return ctx.permissionPresets
  } catch {
    return undefined
  }
}

/** Get a live Session object by id (never throws). */
function liveSession(ctx, id) {
  try {
    const store = ctx.sessions
    if (store !== undefined && store !== null && typeof store.get === 'function') return store.get(id)
  } catch { /* ignore */ }
  return undefined
}

/** Map 'caller'/'inherit'/'same-as-caller' to the caller's current preset name. */
function inheritedPresetName(ctx, service, callerId) {
  if (typeof callerId !== 'string' || callerId === '') return null
  const callerSession = liveSession(ctx, callerId)
  if (callerSession === undefined || callerSession === null) return null
  try {
    return service.current(callerSession)
  } catch {
    return null
  }
}

/** Catalog preset values (never throws). */
function presetNames(service) {
  try {
    const catalog = service.catalog()
    return (catalog.options ?? []).map((option) => option.value)
  } catch {
    return []
  }
}

/** Apply one named preset to a session; returns a JSON-safe outcome. */
function applyPreset(service, session, name) {
  try {
    service.set(session, name)
    return { preset: name, applied: true }
  } catch (error) {
    return { preset: name, applied: false, error: String(error?.message ?? error), available: presetNames(service) }
  }
}
function readResultFile(requested, baseCwd) {
  const raw = String(requested ?? '').trim()
  if (raw === '') return null
  const absolute = /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('/') || raw.startsWith('\\\\')
  const candidates = absolute
    ? [raw]
    : [...(typeof baseCwd === 'string' && baseCwd !== '' ? [join(baseCwd, raw)] : []), join(process.cwd(), raw)]
  for (const candidate of candidates) {
    try {
      const stat = statSync(candidate)
      if (!stat.isFile()) continue
      if (stat.size > 256 * 1024) {
        return { path: candidate, exists: true, size: stat.size, truncated: true }
      }
      return { path: candidate, exists: true, size: stat.size, content: readFileSync(candidate, 'utf8') }
    } catch { /* try next candidate */ }
  }
  return { path: candidates[0] ?? raw, exists: false }
}

// ---------------------------------------------------------------------------
// Model-facing tools.
// ---------------------------------------------------------------------------

function buildTools(ctx) {
  const sessionList = {
    name: 'session_list',
    description:
      'List the DSH sessions this runtime currently holds, with each session id, working directory, title, ' +
      'last turn number and whether a turn is open. Use it to find the id you want to hand work to. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'maximum rows to return (default 50, max 200)' },
      },
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    async execute(args) {
      try {
        const store = ctx.sessions
        if (store === undefined || store === null || typeof store.list !== 'function') {
          return fail('unavailable', 'this deployment exposes no sessions store')
        }
        const limit = clampInt(args?.limit, 1, 200, 50)
        const all = store.list()
        return jsonSafe({
          ok: true,
          total: all.length,
          sessions: all.slice(0, limit).map((session) => sessionView(session, cacheSummary(String(session?.id)))),
        })
      } catch (error) {
        return fail('internal', String(error?.message ?? error))
      }
    },
  }

  const sessionCreate = {
    name: 'session_create',
    description:
      'Create a NEW ordinary DSH session in a chosen working directory, optionally set its title, optionally deliver ' +
      'an initial task (prefixed with a "[跨会话消息 · 来自会话 <id>]" header) and optionally wait for its first reply. ' +
      'Returns the new sessionId; use session_read / session_wait to collect more output later.',
    parameters: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'working directory for the new session (defaults to the host default workspace)' },
        title: { type: 'string', description: 'optional session title, applied after creation' },
        agentPreset: { type: 'string', description: 'optional agent preset name (for example "standard")' },
        prompt: { type: 'string', description: 'optional initial task delivered right after creation' },
        wait: { type: 'boolean', description: 'when prompt is set, wait for the first completed turn and return its reply' },
        timeoutMs: { type: 'integer', description: 'when wait=true, maximum wait for the first reply (default 150000, max 600000)' },
        pollMs: { type: 'integer', description: 'when wait=true, poll interval (default 1000, max 5000)' },
        permissionPreset: {
          type: 'string',
          description: 'optional permission preset for the new worker ("caller" inherits the caller session preset; e.g. workspace-write, danger-full-access). Applies before the first turn.',
        },
        resultFile: { type: 'string', description: 'when wait=true, optional path of a file the worker should produce; its content is returned in resultFile' },
      },
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      try {
        const controller = ctx.sessionController
        if (controller === undefined || controller === null || typeof controller.create !== 'function') {
          return fail('unavailable', 'this deployment exposes no sessionController.create')
        }

        const request = {}
        const cwd = typeof args?.cwd === 'string' ? args.cwd.trim() : ''
        if (cwd !== '') request.cwd = cwd
        const preset = typeof args?.agentPreset === 'string' ? args.agentPreset.trim() : ''
        if (preset !== '') request.agentPreset = preset

        let created
        try {
          created = await controller.create(request)
        } catch (error) {
          return fail('create-rejected', String(error?.message ?? error), { cwd: cwd === '' ? null : cwd })
        }
        const sessionId = typeof created?.sessionId === 'string' ? created.sessionId : ''
        if (sessionId === '') return fail('create-rejected', 'host returned no session id')

        const title = typeof args?.title === 'string' ? args.title.trim() : ''
        let titleApplied = false
        if (title !== '' && typeof controller.rename === 'function') {
          try {
            await controller.rename({ sessionId, title })
            titleApplied = true
          } catch { /* title is cosmetic; keep going */ }
        }

        const caller = typeof exec?.agent?.id === 'string' ? exec.agent.id : null

        // Optional permission preset: applies the host's sandbox+approval bundle to the
        // new worker before its first turn ("caller" inherits the orchestrator's preset).
        const requestedPreset = typeof args?.permissionPreset === 'string' ? args.permissionPreset.trim() : ''
        let permission = null
        if (requestedPreset !== '') {
          const service = permissionService(ctx)
          if (service === undefined || service === null || typeof service.set !== 'function') {
            permission = { requested: requestedPreset, applied: false, error: 'permissionPresets service unavailable' }
          } else {
            let name = requestedPreset
            if (name === 'caller' || name === 'inherit' || name === 'same-as-caller') {
              const inherited = inheritedPresetName(ctx, service, caller)
              if (inherited === null || inherited === '') {
                permission = { requested: requestedPreset, applied: false, error: 'cannot resolve the caller session preset' }
              } else {
                name = inherited
              }
            }
            if (permission === null && (name === 'custom' || name === 'auto')) {
              permission = { requested: requestedPreset, applied: false, error: 'preset "' + name + '" cannot be applied by name' }
            }
            if (permission === null) {
              let session = liveSession(ctx, sessionId)
              if (session === undefined || session === null) {
                try {
                  const resolvedAgent = await controller.resolveAgent(sessionId)
                  session = resolvedAgent?.agent?.session
                } catch { /* keep undefined */ }
              }
              permission = session === undefined || session === null
                ? { preset: name, applied: false, error: 'session not attached yet' }
                : applyPreset(service, session, name)
            }
          }
        }

        const result = {
          ok: true,
          session: { id: sessionId, ...(cwd === '' ? {} : { cwd }), ...(titleApplied ? { title } : {}) },
          agentPreset: typeof created?.agentPreset === 'string' ? created.agentPreset : null,
          titleApplied,
          ...(permission === null ? {} : { permission }),
        }

        const prompt = typeof args?.prompt === 'string' ? args.prompt.trim() : ''
        if (prompt !== '') {
          const language = caller === null ? 'zh' : await headerLanguageFor(ctx, caller)
          const timeoutMs = clampInt(args?.timeoutMs, 1000, 600000, 150000)
          const pollMs = clampInt(args?.pollMs, 200, 5000, 1000)
          const requestId = 'dsh-session-conductor-' + Date.now().toString(36) + '-' +
            Math.random().toString(36).slice(2, 8)
          const signal = exec?.signal instanceof AbortSignal
            ? exec.signal
            : new AbortController().signal
          let admission
          try {
            admission = controller.prompt({
              requestId,
              sessionId,
              mode: 'queue',
              content: [{ type: 'text', text: messageHeader(caller, language) + prompt }],
            }, signal)
          } catch (error) {
            result.promptError = String(error?.message ?? error)
            return jsonSafe(result)
          }
          const outcome = await raceAdmission(admission)
          result.requestId = requestId
          result.admission = outcome.state
          if (outcome.state === 'rejected') {
            result.promptError = String(outcome.error?.message ?? outcome.error)
            return jsonSafe(result)
          }
          if (args?.wait === true) {
            result.reply = await waitForTurn(sessionId, 0, timeoutMs, pollMs, signal)
            const resultFile = typeof args?.resultFile === 'string' ? args.resultFile.trim() : ''
            if (resultFile !== '') result.resultFile = readResultFile(resultFile, cwd === '' ? undefined : cwd)
          }
        }
        return jsonSafe(result)
      } catch (error) {
        return fail('internal', String(error?.stack ?? error?.message ?? error))
      }
    },
  }

  const sessionSend = {
    name: 'session_send',
    description:
      'Deliver one user message into ANOTHER DSH session and let that session\'s own agent run a turn. ' +
      'The message is prefixed with a "[跨会话消息 · 来自会话 <id>]" header and queued behind any turn already ' +
      'running there. Set wait=true to also block until the target finishes its next completed turn and return ' +
      'that turn\'s reply (default false: return as soon as the prompt is admitted).',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'target session id (exact id, unique id prefix, or unique title substring)' },
        text: { type: 'string', description: 'the message to deliver into that session' },
        wait: { type: 'boolean', description: 'wait for the target to finish its next completed turn and return the reply (default false)' },
        timeoutMs: { type: 'integer', description: 'when wait=true, maximum time to wait for the reply (default 150000, max 600000)' },
        pollMs: { type: 'integer', description: 'when wait=true, poll interval (default 1000, max 5000)' },
        resultFile: { type: 'string', description: 'when wait=true, optional path of a file the target should produce; its content is returned in resultFile' },
      },
      required: ['sessionId', 'text'],
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      try {
        const controller = ctx.sessionController
        if (controller === undefined || controller === null || typeof controller.prompt !== 'function') {
          return fail('unavailable', 'this deployment exposes no sessionController.prompt')
        }
        const text = String(args?.text ?? '')
        if (text.trim() === '') return fail('invalid-request', 'text must not be empty')

        const resolved = resolveSession(ctx, args?.sessionId)
        let target = resolved.session
        if (resolved.error !== undefined) {
          // A cold session is not in the in-memory store; the controller may still
          // be able to wake it from the durable log when the caller passed a full id.
          const want = String(args?.sessionId ?? '').trim()
          const wakeable = SESSION_ID_RE.test(want) && typeof controller.resolveAgent === 'function'
          if (!wakeable) return resolved.error
          try {
            const woken = await controller.resolveAgent(want)
            if (woken?.agent === undefined || woken?.agent === null) return resolved.error
          } catch {
            return resolved.error
          }
          target = { id: want }
        }
        const targetId = String(target.id)

        const caller = typeof exec?.agent?.id === 'string' ? exec.agent.id : null
        const header = messageHeader(caller, await headerLanguageFor(ctx, targetId))
        const wantWait = args?.wait === true
        const timeoutMs = clampInt(args?.timeoutMs, 1000, 600000, 150000)
        const pollMs = clampInt(args?.pollMs, 200, 5000, 1000)
        let baselineTurn = null
        if (wantWait) {
          const before = await readSessionInfo(targetId)
          baselineTurn = before === null ? 0 : before.lastTurn
        }

        const requestId = 'dsh-session-conductor-' + Date.now().toString(36) + '-' +
          Math.random().toString(36).slice(2, 8)

        // DSH 0.2.2-rc.5: SessionController.prompt(request, signal) requires an AbortSignal.
        const signal = exec?.signal instanceof AbortSignal
          ? exec.signal
          : new AbortController().signal

        let admission
        try {
          admission = controller.prompt({
            requestId,
            sessionId: targetId,
            mode: 'queue',
            content: [{ type: 'text', text: header + text }],
          }, signal)
        } catch (error) {
          return fail('prompt-rejected', String(error?.message ?? error), { target: sessionView(target) })
        }

        const outcome = await raceAdmission(admission)
        if (outcome.state === 'rejected') {
          return fail('prompt-rejected', String(outcome.error?.message ?? outcome.error), {
            target: sessionView(target),
          })
        }

        const result = {
          ok: true,
          target: sessionView(target),
          requestId,
          admission: outcome.state,
          caller,
          header,
          baselineTurn,
        }

        if (wantWait) {
          const waited = await waitForTurn(targetId, baselineTurn ?? 0, timeoutMs, pollMs, signal)
          result.reply = waited
          if (!waited.ok && waited.code === 'aborted') result.waitAborted = true
          const resultFile = typeof args?.resultFile === 'string' ? args.resultFile.trim() : ''
          if (resultFile !== '') {
            const info = await readSessionInfo(targetId)
            const cwd = typeof target?.header?.cwd === 'string' ? target.header.cwd : info?.cwd
            result.resultFile = readResultFile(resultFile, cwd)
          }
        }
        return jsonSafe(result)
      } catch (error) {
        return fail('internal', String(error?.stack ?? error?.message ?? error))
      }
    },
  }

  const sessionRead = {
    name: 'session_read',
    description:
      'Read the latest turns of another DSH session (works for live and cold sessions). Returns each turn\'s ' +
      'user prompt and assistant reply, plus the session title, last turn number and whether a turn is open. ' +
      'Use together with session_send(wait=true) or session_wait to collect a worker session\'s output.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'target session id (exact id or unique id prefix)' },
        turns: { type: 'integer', description: 'how many latest turns to return (default 2, max 20)' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    async execute(args) {
      try {
        const resolved = resolveId(ctx, args?.sessionId)
        if (resolved.error !== undefined) return resolved.error
        const id = resolved.id
        const info = await readSessionInfo(id, { preferLog: true })
        if (info === null) return fail('unavailable', 'no projection cache or session log found for ' + id)
        const limit = clampInt(args?.turns, 1, 20, 2)
        const session = { id }
        if (typeof info.title === 'string' && info.title !== '') session.title = info.title
        if (typeof info.cwd === 'string' && info.cwd !== '') session.cwd = info.cwd
        if (typeof info.preset === 'string' && info.preset !== '') session.preset = info.preset
        return jsonSafe({
          ok: true,
          session,
          lastTurn: info.lastTurn,
          open: info.open,
          turns: info.turns.slice(-limit),
        })
      } catch (error) {
        return fail('internal', String(error?.stack ?? error?.message ?? error))
      }
    },
  }

  const sessionWait = {
    name: 'session_wait',
    description:
      'Wait until another DSH session finishes a completed turn, then return that turn (prompt + reply). ' +
      'By default waits for the next turn after the current state; pass afterTurn to wait for a specific turn ' +
      'number (for example the baselineTurn returned by session_send). Returns code=timeout when the deadline passes.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'target session id (exact id or unique id prefix)' },
        afterTurn: { type: 'integer', description: 'wait for a completed turn numbered above this (default: current state)' },
        timeoutMs: { type: 'integer', description: 'maximum time to wait (default 150000, max 600000)' },
        pollMs: { type: 'integer', description: 'poll interval (default 1000, max 5000)' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      try {
        const resolved = resolveId(ctx, args?.sessionId)
        if (resolved.error !== undefined) return resolved.error
        const id = resolved.id
        const timeoutMs = clampInt(args?.timeoutMs, 1000, 600000, 150000)
        const pollMs = clampInt(args?.pollMs, 200, 5000, 1000)
        const signal = exec?.signal instanceof AbortSignal
          ? exec.signal
          : new AbortController().signal

        let afterTurn
        if (Number.isInteger(args?.afterTurn) && args.afterTurn >= 0) {
          afterTurn = args.afterTurn
        } else {
          const baseline = await readSessionInfo(id)
          if (baseline === null) return fail('unavailable', 'no projection cache or session log found for ' + id)
          afterTurn = baseline.open ? baseline.lastTurn - 1 : baseline.lastTurn
        }

        const waited = await waitForTurn(id, afterTurn, timeoutMs, pollMs, signal)
        const result = { session: { id }, afterTurn, ...waited }
        result.ok = waited.ok === true
        return jsonSafe(result)
      } catch (error) {
        return fail('internal', String(error?.stack ?? error?.message ?? error))
      }
    },
  }

  const sessionCancel = {
    name: 'session_cancel',
    description:
      'Cancel the turn currently running in another live DSH session. Pending inbox work is kept; the target must be ' +
      'attached (live in this runtime). Use it when a worker is stuck or clearly heading the wrong way.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'target session id (exact id, unique id prefix, or unique title substring)' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    async execute(args) {
      try {
        const controller = ctx.sessionController
        if (controller === undefined || controller === null || typeof controller.cancel !== 'function') {
          return fail('unavailable', 'this deployment exposes no sessionController.cancel')
        }
        const resolved = resolveId(ctx, args?.sessionId)
        if (resolved.error !== undefined) return resolved.error
        const id = resolved.id
        try {
          const value = await controller.cancel({ sessionId: id })
          return jsonSafe({ ok: true, session: { id }, accepted: value?.accepted === true })
        } catch (error) {
          return fail('cancel-rejected', String(error?.message ?? error), { session: { id } })
        }
      } catch (error) {
        return fail('internal', String(error?.stack ?? error?.message ?? error))
      }
    },
  }

  const sessionSteer = {
    name: 'session_steer',
    description:
      'Inject a message into the RUNNING turn of another DSH session (host prompt mode "steer") instead of queueing it ' +
      'for a later turn. Use it to correct a worker mid-task. When the target has no running turn the host may reject ' +
      'the steer; session_send (queue mode) is the safe fallback.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'target session id (exact id, unique id prefix, or unique title substring)' },
        text: { type: 'string', description: 'the steering message injected into the running turn' },
        wait: { type: 'boolean', description: 'wait for the steered turn to finish and return its result (default false)' },
        timeoutMs: { type: 'integer', description: 'when wait=true, maximum wait for the turn (default 150000, max 600000)' },
        pollMs: { type: 'integer', description: 'when wait=true, poll interval (default 1000, max 5000)' },
      },
      required: ['sessionId', 'text'],
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      try {
        const controller = ctx.sessionController
        if (controller === undefined || controller === null || typeof controller.prompt !== 'function') {
          return fail('unavailable', 'this deployment exposes no sessionController.prompt')
        }
        const text = String(args?.text ?? '')
        if (text.trim() === '') return fail('invalid-request', 'text must not be empty')
        const live = resolveSession(ctx, args?.sessionId)
        if (live.error !== undefined) return live.error
        const id = String(live.session.id)
        // The projection cache can lag a running turn; the durable log is authoritative here.
        const before = await readSessionInfo(id, { preferLog: true })
        if (before !== null && before.open === false) {
          return fail('steer-unavailable', 'target session has no running turn; use session_send (queue mode) instead', {
            session: sessionView(live.session),
            lastTurn: before.lastTurn,
          })
        }
        const afterTurn = before === null ? 0 : Math.max(before.lastTurn - 1, 0)
        const timeoutMs = clampInt(args?.timeoutMs, 1000, 600000, 150000)
        const pollMs = clampInt(args?.pollMs, 200, 5000, 1000)
        const caller = typeof exec?.agent?.id === 'string' ? exec.agent.id : null
        const signal = exec?.signal instanceof AbortSignal
          ? exec.signal
          : new AbortController().signal
        const { requestId, outcome } = await deliverPrompt(controller, id, text, 'steer', signal, caller, headerLanguageOf(before))
        if (outcome.state === 'rejected') {
          return fail('steer-rejected', String(outcome.error?.message ?? outcome.error), { session: sessionView(live.session) })
        }
        const result = { ok: true, session: sessionView(live.session), requestId, admission: outcome.state, afterTurn }
        if (args?.wait === true) result.reply = await waitForTurn(id, afterTurn, timeoutMs, pollMs, signal)
        return jsonSafe(result)
      } catch (error) {
        return fail('internal', String(error?.stack ?? error?.message ?? error))
      }
    },
  }

  const sessionBroadcast = {
    name: 'session_broadcast',
    description:
      'Send ONE message to several DSH sessions at once (queue mode, each prefixed with the caller header). Set ' +
      'wait=true to also wait for every target\'s next completed turn and return each reply. Returns per-target results.',
    parameters: {
      type: 'object',
      properties: {
        sessionIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'target session ids (exact ids, unique id prefixes, or unique title substrings); 1-50 items',
        },
        text: { type: 'string', description: 'the message to deliver to every target' },
        wait: { type: 'boolean', description: 'wait for each target to finish its next completed turn (default false)' },
        timeoutMs: { type: 'integer', description: 'when wait=true, maximum wait per target (default 150000, max 600000)' },
        pollMs: { type: 'integer', description: 'when wait=true, poll interval (default 1000, max 5000)' },
      },
      required: ['sessionIds', 'text'],
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      try {
        const controller = ctx.sessionController
        if (controller === undefined || controller === null || typeof controller.prompt !== 'function') {
          return fail('unavailable', 'this deployment exposes no sessionController.prompt')
        }
        const text = String(args?.text ?? '')
        if (text.trim() === '') return fail('invalid-request', 'text must not be empty')
        const requested = Array.isArray(args?.sessionIds) ? args.sessionIds : []
        const unique = [...new Set(requested.map((item) => String(item ?? '').trim()).filter((item) => item !== ''))]
        if (unique.length === 0) return fail('invalid-request', 'sessionIds must contain at least one session id')
        if (unique.length > 50) return fail('invalid-request', 'at most 50 sessions per broadcast')
        const wait = args?.wait === true
        const timeoutMs = clampInt(args?.timeoutMs, 1000, 600000, 150000)
        const pollMs = clampInt(args?.pollMs, 200, 5000, 1000)
        const caller = typeof exec?.agent?.id === 'string' ? exec.agent.id : null
        const signal = exec?.signal instanceof AbortSignal
          ? exec.signal
          : new AbortController().signal

        const results = []
        const pending = []
        for (const needle of unique) {
          const resolved = resolveSession(ctx, needle)
          if (resolved.error !== undefined) {
            results.push({ sessionId: needle, ok: false, error: resolved.error.message })
            continue
          }
          const id = String(resolved.session.id)
          const before = await readSessionInfo(id)
          const baseline = before === null ? 0 : before.lastTurn
          const language = headerLanguageOf(before)
          try {
            const { requestId, outcome } = await deliverPrompt(controller, id, text, 'queue', signal, caller, language)
            if (outcome.state === 'rejected') {
              results.push({ sessionId: id, ok: false, error: String(outcome.error?.message ?? outcome.error) })
              continue
            }
            const entry = { sessionId: id, ok: true, requestId, admission: outcome.state, baselineTurn: baseline }
            results.push(entry)
            if (wait) {
              pending.push(waitForTurn(id, baseline, timeoutMs, pollMs, signal).then((waited) => { entry.reply = waited }))
            }
          } catch (error) {
            results.push({ sessionId: id, ok: false, error: String(error?.message ?? error) })
          }
        }
        if (pending.length > 0) await Promise.all(pending)
        return jsonSafe({
          ok: true,
          requested: unique.length,
          sent: results.filter((item) => item.ok === true).length,
          results,
        })
      } catch (error) {
        return fail('internal', String(error?.stack ?? error?.message ?? error))
      }
    },
  }

  const sessionPermission = {
    name: 'session_permission',
    description:
      'Inspect or change the permission preset (sandbox mode + approval policy bundle) of a DSH session. With no args it ' +
      'returns the preset catalog plus the caller session\'s current preset; pass sessionId to inspect another session; ' +
      'pass preset to apply one (e.g. workspace-write, danger-full-access). Pick the least privilege a worker needs.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'target session id (defaults to the caller session)' },
        preset: { type: 'string', description: 'permission preset to apply; omit to inspect only' },
      },
      additionalProperties: false,
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      try {
        const service = permissionService(ctx)
        if (service === undefined || service === null || typeof service.current !== 'function') {
          return fail('unavailable', 'this deployment exposes no permissionPresets service')
        }
        let catalog
        try {
          catalog = service.catalog()
        } catch {
          catalog = { options: [], defaultOptions: [], defaultPreset: null }
        }
        const targetId = typeof args?.sessionId === 'string' && args.sessionId.trim() !== ''
          ? args.sessionId.trim()
          : (typeof exec?.agent?.id === 'string' ? exec.agent.id : null)
        if (targetId === null) return fail('invalid-request', 'no target session id available')

        let session = liveSession(ctx, targetId)
        if (session === undefined || session === null) {
          const resolved = resolveId(ctx, targetId)
          if (resolved.error !== undefined) return resolved.error
          const info = await readSessionInfo(resolved.id)
          return jsonSafe({
            ok: true,
            live: false,
            session: { id: resolved.id, ...(info?.preset ? { preset: info.preset } : {}) },
            current: info?.preset ?? null,
            catalog: { options: catalog.options, defaultPreset: catalog.defaultPreset, defaultOptions: catalog.defaultOptions },
          })
        }

        let current = null
        try {
          current = service.current(session)
        } catch { /* ignore */ }

        const requested = typeof args?.preset === 'string' ? args.preset.trim() : ''
        if (requested !== '') {
          const applied = applyPreset(service, session, requested)
          return jsonSafe({
            ok: applied.applied === true,
            live: true,
            session: { id: targetId },
            previous: current,
            ...applied,
            catalog: { options: catalog.options, defaultPreset: catalog.defaultPreset },
          })
        }

        return jsonSafe({
          ok: true,
          live: true,
          session: { id: targetId, ...(current === null || current === '' ? {} : { preset: current }) },
          current,
          catalog: { options: catalog.options, defaultPreset: catalog.defaultPreset, defaultOptions: catalog.defaultOptions },
        })
      } catch (error) {
        return fail('internal', String(error?.stack ?? error?.message ?? error))
      }
    },
  }

  return [sessionList, sessionCreate, sessionSend, sessionRead, sessionWait, sessionCancel, sessionSteer, sessionBroadcast, sessionPermission]
}

export function apply(ctx) {
  crumb('apply() called')
  const services = ['tools', 'sessions', 'sessionController']
    .map((service) => service + '=' + (ctx[service] === undefined ? 'missing' : 'ok'))
    .join(' ')
  crumb('services: ' + services)
  ctx.effect(() => {
    const disposers = []
    try {
      for (const tool of buildTools(ctx)) {
        const dispose = ctx.tools.register(tool)
        if (typeof dispose === 'function') disposers.push(dispose)
      }
    } catch (error) {
      try {
        ctx.logger?.warn?.('[dsh-session-conductor] tool registration failed: ' + String(error?.message ?? error))
      } catch { /* ignore */ }
    }
    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch { /* ignore */ }
      }
    }
  }, 'dsh-session-conductor: tools')
}
