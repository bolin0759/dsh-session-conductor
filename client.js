/**
 * dsh-session-conductor — Web client half.
 *
 * Renders the nine conductor tools as compact cards in the transcript:
 * session tables, reply bubbles, permission presets and broadcast results.
 * Loaded by the DSH Web client as a lazy module table factory.
 */

window.__ModuleLoader__.load({
  id: '@bolin001/dsh-session-conductor',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState } = React

    // ---------------------------------------------------------------------
    // Locale
    // ---------------------------------------------------------------------
    const LOCALE = {
      en: {
        running: 'running',
        finished: 'done',
        failed: 'failed',
        detail: 'details',
        collapse: 'collapse',
        sessions: 'sessions',
        runningCount: 'running',
        openTurn: 'turn open',
        idle: 'idle',
        turn: 'turn',
        preset: 'preset',
        target: 'target',
        created: 'new session',
        reply: 'reply',
        noReply: 'no reply yet',
        timeout: 'timed out',
        accepted: 'accepted',
        pending: 'pending',
        rejected: 'rejected',
        results: 'results',
        sent: 'sent',
        catalog: 'presets',
        current: 'current',
        defaultPreset: 'default',
        noSessions: 'no sessions',
        error: 'error',
        dockTitle: 'Conductor',
        dockSessions: 'sessions',
        dockRunning: 'running',
        dockEmpty: 'no sessions yet',
        dockOpen: 'open',
        dockRefresh: 'refresh',
        dockClose: 'close',
      },
      zh: {
        running: '运行中',
        finished: '完成',
        failed: '失败',
        detail: '详情',
        collapse: '收起',
        sessions: '个会话',
        runningCount: '运行中',
        openTurn: '回合进行中',
        idle: '空闲',
        turn: '回合',
        preset: '预设',
        target: '目标',
        created: '新会话',
        reply: '回复',
        noReply: '暂无回复',
        timeout: '等待超时',
        accepted: '已受理',
        pending: '排队中',
        rejected: '被拒绝',
        results: '结果',
        sent: '已发送',
        catalog: '预设',
        current: '当前',
        defaultPreset: '默认',
        noSessions: '没有会话',
        error: '错误',
        dockTitle: '指挥台',
        dockSessions: '个会话',
        dockRunning: '运行中',
        dockEmpty: '还没有会话',
        dockOpen: '打开',
        dockRefresh: '刷新',
        dockClose: '关闭',
      },
    }

    // ---------------------------------------------------------------------
    // Styles (inherit theme; no hard-coded palette except status dots)
    // ---------------------------------------------------------------------
    const border = 'color-mix(in srgb, currentColor 18%, transparent)'
    const soft = 'color-mix(in srgb, currentColor 5%, transparent)'
    const S = {
      card: {
        border: '1px solid ' + border,
        borderRadius: 10,
        padding: '8px 10px',
        margin: '3px 0',
        fontSize: 12,
        lineHeight: 1.55,
        background: soft,
      },
      head: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      title: { fontWeight: 600 },
      muted: { opacity: 0.65 },
      chip: {
        padding: '0 6px',
        borderRadius: 999,
        border: '1px solid ' + border,
        fontSize: 11,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
      },
      dot: (on) => ({
        width: 7,
        height: 7,
        borderRadius: '50%',
        display: 'inline-block',
        background: on ? '#22c55e' : 'color-mix(in srgb, currentColor 35%, transparent)',
      }),
      toggle: {
        background: 'none',
        border: 'none',
        padding: 0,
        marginLeft: 'auto',
        color: 'inherit',
        opacity: 0.65,
        fontSize: 11,
        cursor: 'pointer',
        textDecoration: 'underline',
      },
      pre: {
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        margin: '6px 0 0',
        fontFamily: 'inherit',
        fontSize: 11.5,
        opacity: 0.9,
        maxHeight: 360,
        overflow: 'auto',
      },
      table: { width: '100%', borderCollapse: 'collapse', marginTop: 6 },
      cell: {
        padding: '3px 6px',
        textAlign: 'left',
        borderTop: '1px solid ' + border,
        verticalAlign: 'top',
      },
    }

    // ---------------------------------------------------------------------
    // Data helpers
    // ---------------------------------------------------------------------
    function resultText(block) {
      if (!block || !Array.isArray(block.content)) return ''
      return block.content
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n')
    }

    function parseJson(value) {
      if (typeof value !== 'string' || value.trim() === '') return null
      try {
        return JSON.parse(value)
      } catch {
        return null
      }
    }

    function resultJson(block) {
      return parseJson(resultText(block))
    }

    function argsJson(block) {
      if (!block) return null
      const direct = parseJson(block.argsRaw)
      if (direct) return direct
      if (block.call && typeof block.call.argsRaw === 'string') return parseJson(block.call.argsRaw)
      return null
    }

    function shortId(id) {
      const text = typeof id === 'string' ? id : ''
      if (text === '') return ''
      return text.length > 18 ? text.slice(0, 12) + '…' + text.slice(-4) : text
    }

    function baseName(pathValue) {
      const text = typeof pathValue === 'string' ? pathValue.replace(/[\\/]+$/, '') : ''
      const index = Math.max(text.lastIndexOf('\\'), text.lastIndexOf('/'))
      return index >= 0 ? text.slice(index + 1) : text
    }

    function truncate(text, max) {
      const value = typeof text === 'string' ? text.trim() : ''
      if (value.length <= max) return value
      return value.slice(0, max) + '…'
    }

    function phaseOf(props) {
      if (props.phase === 'preparing') return 'preparing'
      if (props.phase === 'start') return 'start'
      if (props.block && props.block.isError) return 'error'
      return 'ok'
    }

    function stateLabel(props, t) {
      const phase = phaseOf(props)
      if (phase === 'preparing' || phase === 'start') return t('running')
      if (phase === 'error') return t('failed')
      return t('finished')
    }

    // ---------------------------------------------------------------------
    // Generic card shell
    // ---------------------------------------------------------------------
    function Card(props) {
      const [open, setOpen] = useState(false)
      const body = props.children
      return h(
        'div',
        { 'data-tool': props.tool, 'data-state': props.state, style: S.card },
        h(
          'div',
          { style: S.head },
          h('span', { style: S.dot(props.state === 'running') }),
          h('span', { style: S.title }, props.title),
          props.meta ? h('span', { style: S.muted }, props.meta) : null,
          body ? h('button', { type: 'button', style: S.toggle, onClick: () => setOpen(!open) }, open ? props.collapseLabel : props.detailLabel) : null,
        ),
        body && open ? body : null,
      )
    }

    function Pre(props) {
      return h('div', { style: S.pre }, props.text)
    }

    function Chip(props) {
      return h('span', { style: S.chip }, props.text)
    }

    function TurnView(props) {
      const turn = props.turn
      if (!turn || typeof turn !== 'object') return null
      return h(
        'div',
        null,
        turn.prompt ? h('div', { style: S.muted }, '← ' + truncate(turn.prompt, 4000)) : null,
        turn.response ? h('div', null, '→ ' + truncate(turn.response, 4000)) : null,
        turn.reason ? h('div', { style: S.muted }, '[' + turn.reason + ']') : null,
      )
    }

    function errorText(props) {
      const text = resultText(props.block)
      return text || (props.block && props.block.error ? String(props.block.error.code || props.block.error.name || 'error') : 'error')
    }

    function useCardData(props) {
      const result = resultJson(props.block)
      const args = argsJson(props.block)
      return { result, args }
    }

    // ---------------------------------------------------------------------
    // Rows
    // ---------------------------------------------------------------------
    function SessionListRow(props) {
      const { t } = props
      const state = phaseOf(props) === 'ok' ? 'ok' : phaseOf(props)
      const { result } = useCardData(props)
      const sessions = result && Array.isArray(result.sessions) ? result.sessions : []
      const running = sessions.filter((item) => item && item.open === true).length
      const meta = result
        ? String(result.total !== undefined ? result.total : sessions.length) + ' ' + t('sessions') + (running ? ' · ' + running + ' ' + t('runningCount') : '')
        : stateLabel(props, t)
      return h(
        Card,
        {
          tool: 'session_list', state, title: t('sessions'), meta,
          detailLabel: t('detail'), collapseLabel: t('collapse'),
        },
        sessions.length === 0
          ? h(Pre, { text: t('noSessions') })
          : h(
            'table',
            { style: S.table },
            h(
              'thead',
              null,
              h('tr', null, [t('sessions'), 'cwd', t('preset'), t('turn')].map((label, index) => h('th', { key: index, style: S.cell }, label))),
            ),
            h(
              'tbody',
              null,
              sessions.map((item, index) =>
                h(
                  'tr',
                  { key: index },
                  h('td', { style: S.cell }, h('span', { style: S.dot(item.open === true) }), ' ', truncate(item.title || shortId(item.id), 40)),
                  h('td', { style: S.cell }, baseName(item.cwd) || '—'),
                  h('td', { style: S.cell }, item.preset || '—'),
                  h('td', { style: S.cell }, item.lastTurn === undefined ? '—' : String(item.lastTurn)),
                ),
              ),
            ),
          ),
      )
    }

    function SessionSendRow(props) {
      const { t } = props
      const state = phaseOf(props)
      const { result, args } = useCardData(props)
      const target = (args && (args.sessionId || args.target)) || (result && result.target && result.target.id) || ''
      const reply = result && result.reply && result.reply.turn ? result.reply.turn : null
      const failed = state === 'error' || (result && result.ok === false)
      const meta = failed
        ? t('failed')
        : reply
          ? t('reply') + ': ' + truncate(reply.response, 80)
          : result && result.admission
            ? t(result.admission) || result.admission
            : stateLabel(props, t)
      return h(
        Card,
        {
          tool: 'session_send', state, title: t('target') + ' ' + (shortId(target) || '…'), meta,
          detailLabel: t('detail'), collapseLabel: t('collapse'),
        },
        h(
          'div',
          null,
          result && result.header ? h(Pre, { text: result.header }) : null,
          result && result.requestId ? h('div', { style: S.muted }, 'requestId: ' + result.requestId) : null,
          reply ? h(Pre, { text: (reply.prompt || '') + '\n\n→ ' + (reply.response || t('noReply')) }) : null,
          result && result.resultFile
            ? h('div', { style: S.muted }, 'file: ' + (result.resultFile.path || '') + ' (' + String(result.resultFile.size || 0) + ' bytes)')
            : null,
          state === 'error' ? h(Pre, { text: errorText(props) }) : null,
        ),
      )
    }

    function SessionCreateRow(props) {
      const { t } = props
      const state = phaseOf(props)
      const { result } = useCardData(props)
      const session = result && result.session ? result.session : null
      const reply = result && result.reply && result.reply.turn ? result.reply.turn : null
      const permission = result && result.permission ? result.permission : null
      const meta = session
        ? (session.title || shortId(session.id)) + (permission && permission.preset ? ' · ' + permission.preset : '') + (reply && reply.response ? ' · ' + truncate(reply.response, 60) : '')
        : stateLabel(props, t)
      return h(
        Card,
        { tool: 'session_create', state, title: t('created'), meta, detailLabel: t('detail'), collapseLabel: t('collapse') },
        h(
          'div',
          null,
          session ? h('div', null, t('target') + ': ' + session.id + (session.title ? ' (' + session.title + ')' : '')) : null,
          permission ? h('div', null, t('preset') + ': ' + permission.preset + (permission.applied === false ? ' (' + (permission.error || '') + ')' : '')) : null,
          reply ? h(Pre, { text: (reply.prompt || '') + '\n\n→ ' + (reply.response || t('noReply')) }) : null,
          state === 'error' ? h(Pre, { text: errorText(props) }) : null,
        ),
      )
    }

    function SessionReadRow(props) {
      const { t } = props
      const state = phaseOf(props)
      const { result } = useCardData(props)
      const turns = result && Array.isArray(result.turns) ? result.turns : []
      const meta = result ? (result.session && result.session.title ? result.session.title + ' · ' : '') + String(result.lastTurn || 0) + ' ' + t('turn') : stateLabel(props, t)
      return h(
        Card,
        { tool: 'session_read', state, title: t('reply'), meta, detailLabel: t('detail'), collapseLabel: t('collapse') },
        h(
          'div',
          null,
          turns.length === 0 ? h(Pre, { text: t('noReply') }) : null,
          turns.map((turn, index) => h(Pre, { key: index, text: (turn.prompt ? '← ' + truncate(turn.prompt, 4000) + '\n' : '') + '→ ' + (turn.response || t('noReply')) + (turn.reason ? '\n[' + turn.reason + ']' : '') })),
          state === 'error' ? h(Pre, { text: errorText(props) }) : null,
        ),
      )
    }

    function SessionWaitRow(props) {
      const { t } = props
      const state = phaseOf(props)
      const { result } = useCardData(props)
      const turn = result && result.turn ? result.turn : null
      const timedOut = result && result.ok === false
      const meta = timedOut ? t('timeout') : turn ? truncate(turn.response, 90) : stateLabel(props, t)
      return h(
        Card,
        { tool: 'session_wait', state, title: t('reply'), meta, detailLabel: t('detail'), collapseLabel: t('collapse') },
        h(
          'div',
          null,
          result && result.session ? h('div', { style: S.muted }, result.session.id) : null,
          turn ? h(Pre, { text: (turn.prompt || '') + '\n\n→ ' + (turn.response || t('noReply')) }) : null,
          timedOut ? h(Pre, { text: JSON.stringify(result) }) : null,
          state === 'error' ? h(Pre, { text: errorText(props) }) : null,
        ),
      )
    }

    function SessionCancelRow(props) {
      const { t } = props
      const state = phaseOf(props)
      const { result } = useCardData(props)
      const ok = result && result.ok === true
      return h(
        Card,
        { tool: 'session_cancel', state, title: t('target'), meta: ok ? t('accepted') : stateLabel(props, t), detailLabel: t('detail'), collapseLabel: t('collapse') },
        h('div', null, result && result.session ? h('div', { style: S.muted }, result.session.id) : null, state === 'error' ? h(Pre, { text: errorText(props) }) : null),
      )
    }

    function SessionSteerRow(props) {
      const { t } = props
      const state = phaseOf(props)
      const { result, args } = useCardData(props)
      const reply = result && result.reply && result.reply.turn ? result.reply.turn : null
      return h(
        Card,
        {
          tool: 'session_steer', state,
          title: t('target') + ' ' + shortId(args && args.sessionId ? args.sessionId : result && result.session ? result.session.id : ''),
          meta: reply ? truncate(reply.response, 80) : result && result.admission ? t(result.admission) || result.admission : stateLabel(props, t),
          detailLabel: t('detail'), collapseLabel: t('collapse'),
        },
        h('div', null, args && args.text ? h(Pre, { text: '→ ' + truncate(args.text, 2000) }) : null, reply ? h(Pre, { text: '← ' + (reply.response || t('noReply')) }) : null, state === 'error' ? h(Pre, { text: errorText(props) }) : null),
      )
    }

    function SessionBroadcastRow(props) {
      const { t } = props
      const state = phaseOf(props)
      const { result } = useCardData(props)
      const results = result && Array.isArray(result.results) ? result.results : []
      const meta = result ? String(result.sent || 0) + '/' + String(result.requested || results.length) + ' ' + t('sent') : stateLabel(props, t)
      return h(
        Card,
        { tool: 'session_broadcast', state, title: t('results'), meta, detailLabel: t('detail'), collapseLabel: t('collapse') },
        results.map((item, index) =>
          h(
            Pre,
            {
              key: index,
              text:
                shortId(item.sessionId) +
                ' · ' +
                (item.ok ? (item.reply && item.reply.turn ? truncate(item.reply.turn.response, 400) : t('accepted')) : t('failed') + ': ' + (item.error || '')),
            },
          ),
        ),
      )
    }

    function SessionPermissionRow(props) {
      const { t } = props
      const state = phaseOf(props)
      const { result, args } = useCardData(props)
      const catalog = result && result.catalog ? result.catalog : null
      const options = catalog && Array.isArray(catalog.options) ? catalog.options : []
      const current = result && result.current ? result.current : null
      const meta = (args && args.preset ? args.preset : current) || stateLabel(props, t)
      return h(
        Card,
        { tool: 'session_permission', state, title: t('catalog'), meta, detailLabel: t('detail'), collapseLabel: t('collapse') },
        h(
          'div',
          null,
          options.length === 0
            ? h(Pre, { text: state === 'error' ? errorText(props) : '—' })
            : h(
              'div',
              { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 } },
              options.map((option, index) =>
                h(
                  'span',
                  { key: index, style: S.chip },
                  String(option.value) + (option.value === current ? ' ✓' : '') + (catalog.defaultPreset === option.value ? ' (' + t('defaultPreset') + ')' : ''),
                ),
              ),
            ),
          result && result.session ? h('div', { style: S.muted, marginTop: 4 }, result.session.id) : null,
        ),
      )
    }

    // ---------------------------------------------------------------------
    // Composer dock pill: live session overview (v1.4)
    // ---------------------------------------------------------------------
    function useSnapshot(observable) {
      const read = () => (observable && typeof observable.getSnapshot === 'function' ? observable.getSnapshot() : undefined)
      const [value, setValue] = useState(read)
      React.useEffect(() => {
        if (!observable || typeof observable.subscribe !== 'function') return undefined
        setValue(read())
        const dispose = observable.subscribe(() => setValue(read()))
        return typeof dispose === 'function' ? dispose : undefined
      }, [observable])
      return value
    }

    function ConductorPill(props) {
      const { t } = props
      const [open, setOpen] = useState(false)
      const list = useSnapshot(props.hooks && props.hooks.sessions)
      const byId = list && list.byId ? list.byId : {}
      const ids = list && Array.isArray(list.ids) ? list.ids : []
      const rows = ids
        .map((id) => byId[id])
        .filter((row) => row && row.blank !== true && row.origin !== 'subagent')
        .sort((left, right) => Number(right.running === true) - Number(left.running === true))
      const running = rows.filter((row) => row.running === true).length
      const total = rows.length
      const openSession = props.openSession
      const refresh = props.refresh
      return h(
        'div',
        { style: { position: 'relative', display: 'inline-flex' } },
        h(
          'button',
          {
            type: 'button',
            title: t('dockTitle'),
            onClick: () => setOpen(!open),
            style: {
              display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: '2px 9px', borderRadius: 999, border: '1px solid ' + border,
              background: 'transparent', color: 'inherit', font: 'inherit',
              fontSize: 11, lineHeight: '18px', cursor: 'pointer', opacity: 0.9,
            },
          },
          h('span', { style: S.dot(running > 0) }),
          h('span', null, t('dockTitle')),
          h('span', { style: { opacity: 0.65 } }, total + ' ' + t('dockSessions') + (running > 0 ? ' · ' + running + ' ' + t('dockRunning') : '')),
        ),
        open
          ? h(
            'div',
            {
              style: {
                position: 'absolute', bottom: 'calc(100% + 8px)', left: 0, zIndex: 30,
                width: 340, maxWidth: 'calc(100vw - 48px)', maxHeight: 340, overflow: 'auto',
                border: '1px solid ' + border, borderRadius: 10, padding: '8px 10px',
                background: 'var(--dsh-surface, Canvas)', color: 'inherit',
                boxShadow: '0 8px 24px rgba(0,0,0,0.28)', fontSize: 12, lineHeight: 1.5,
              },
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
              h('span', { style: { fontWeight: 600 } }, t('dockTitle')),
              h('span', { style: S.muted }, total + ' ' + t('dockSessions') + ' · ' + running + ' ' + t('dockRunning')),
              h('button', { type: 'button', style: S.toggle, onClick: () => setOpen(false) }, t('dockClose')),
            ),
            rows.length === 0
              ? h('div', { style: S.muted }, t('dockEmpty'))
              : rows.map((row) =>
                h(
                  'div',
                  { key: row.id, style: { display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', borderTop: '1px solid ' + border } },
                  h('span', { style: S.dot(row.running === true) }),
                  h(
                    'div',
                    { style: { minWidth: 0, flex: 1 } },
                    h('div', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.displayTitle || row.title || shortId(row.id)),
                    h('div', { style: { opacity: 0.55, fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, baseName(row.cwd) || '—'),
                  ),
                  openSession
                    ? h(
                      'button',
                      {
                        type: 'button',
                        onClick: () => {
                          try { openSession(row.id) } catch {}
                          setOpen(false)
                        },
                        style: {
                          border: '1px solid ' + border, borderRadius: 6, background: 'transparent',
                          color: 'inherit', font: 'inherit', fontSize: 11, padding: '1px 8px', cursor: 'pointer',
                        },
                      },
                      t('dockOpen'),
                    )
                    : null,
                ),
              ),
            refresh
              ? h(
                'div',
                { style: { display: 'flex', justifyContent: 'flex-end', marginTop: 6 } },
                h('button', { type: 'button', style: S.toggle, onClick: () => { try { refresh() } catch {} } }, t('dockRefresh')),
              )
              : null,
          )
          : null,
      )
    }

    const ROWS = [
      ['session_list', SessionListRow],
      ['session_create', SessionCreateRow],
      ['session_send', SessionSendRow],
      ['session_read', SessionReadRow],
      ['session_wait', SessionWaitRow],
      ['session_cancel', SessionCancelRow],
      ['session_steer', SessionSteerRow],
      ['session_broadcast', SessionBroadcastRow],
      ['session_permission', SessionPermissionRow],
    ]

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('sessionConductor', LOCALE), 'dsh-session-conductor: locale')
        for (const [toolName, Row] of ROWS) {
          ctx.slots.inject('tool.call.toolview', () =>
            ctx.slots.register({ name: 'tool.call.toolview', key: toolName, locale: 'sessionConductor' }, Row),
          )
        }
        const sessions = ctx.get('sessions')
        if (sessions && sessions.list) {
          ctx.slots.inject('conversation.composer.dock', () =>
            ctx.slots.register({
              name: 'conversation.composer.dock',
              id: 'session-conductor',
              order: 50,
              locale: 'sessionConductor',
              inject: () => ({
                hooks: { sessions: sessions.list },
                openSession: (sessionId) => {
                  const workspace = ctx.get('uiWorkspace')
                  if (workspace && typeof workspace.openSession === 'function') workspace.openSession(sessionId)
                },
                refresh: () => sessions.refresh(),
              }),
            }, ConductorPill),
          )
        }
      },
    }
  },
})
