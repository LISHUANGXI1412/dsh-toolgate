// @lishuangxi/dsh-toolgate — Web client half.
// A compact chip on the left of the composer opens a checklist of external tool
// bundles. The Host owns the restriction: this surface only sends a selection.
window.__ModuleLoader__.load({
  id: '@lishuangxi/dsh-toolgate',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const EN = {
      chip: 'Tools {visible}/{total}',
      chipNone: 'Tools · built-in only',
      title: 'Injected plugin tools',
      subtitle: 'Only externally installed plugins and MCP servers. DSH built-in tools are always available.',
      all: 'All external',
      none: 'None (built-in only)',
      custom: 'Custom',
      apply: 'Apply',
      applying: 'Applying…',
      applied: 'Applied. This session\'s prompt cache resets once.',
      nextSession: 'No live session: this becomes the default for new sessions.',
      cost: '{count} tools · ≈{tokens} tokens/request',
      builtin: 'Built-in, always on',
      empty: 'No external plugin tools found yet.',
      error: 'Failed: {error}',
      noneFound: '—',
      defaultLabel: 'Default for new sessions',
      modeAll: 'All external',
      modeNone: 'Built-in only',
      modeCustom: 'Custom selection',
    }

    const ZH = {
      chip: '工具 {visible}/{total}',
      chipNone: '工具 · 仅内置',
      title: '注入的插件工具',
      subtitle: '只管外部安装的插件与 MCP 服务；DSH 自带工具始终可用。',
      all: '全部外部',
      none: '无外部（仅内置）',
      custom: '自定义',
      apply: '应用',
      applying: '应用中…',
      applied: '已生效；本会话的 prompt 缓存会重置一次。',
      nextSession: '当前没有活动会话：这次选择会成为新会话的默认值。',
      cost: '{count} 个工具 · ≈{tokens} tokens/请求',
      builtin: '内置，始终可用',
      empty: '还没扫到外部插件工具。',
      error: '失败：{error}',
      noneFound: '—',
      defaultLabel: '新会话默认',
      modeAll: '全部外部',
      modeNone: '仅内置',
      modeCustom: '自定义选择',
    }

    function makeT(ctx) {
      const lang = (ctx && ctx.locale && ctx.locale.language) || (navigator.language || 'en').slice(0, 2)
      const dict = lang === 'zh' ? ZH : EN
      return function t(key, fallback) {
        const value = dict[key]
        return typeof value === 'string' ? value : fallback ?? key
      }
    }

    function makeApi(ctx) {
      function call(method, args) {
        return ctx.connection.rpc.call('/api', 'toolGate/' + method, { args: args ?? {} }).then(
          function (response) {
            if (response && response.ok) return response.value
            const message = response && response.error ? response.error.message : 'toolGate remote call failed'
            const error = new Error(message)
            error.code = response && response.error ? response.error.code : 'REMOTE_FAILED'
            throw error
          },
          function (failure) {
            throw failure
          },
        )
      }
      return {
        getCatalog: () => call('getCatalog', {}),
        getSession: (sessionId) => call('getSession', { sessionId: sessionId ?? null }),
        setSelection: (sessionId, selection) => call('setSelection', { sessionId: sessionId ?? null, selection }),
        setDefault: (selection) => call('setDefault', { selection }),
        status: () => call('status', {}),
      }
    }

    function resolveSessionId(props) {
      const candidates = [
        props && props.session && props.session.id,
        props && props.sessionId,
        props && props.owner && props.owner.session && props.owner.session.id,
        props && props.owner && props.owner.sessionId,
      ]
      for (const value of candidates) if (typeof value === 'string' && value !== '') return value
      return null
    }

    function formatTokens(value) {
      const n = Number(value) || 0
      if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
      return String(Math.round(n))
    }

    const styles = {
      wrap: { position: 'relative', display: 'inline-flex', alignItems: 'center' },
      chip: (open) => ({
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 28,
        padding: '0 10px',
        borderRadius: 14,
        border: '1px solid var(--border, rgba(127,127,127,.35))',
        background: open ? 'var(--surface-hover, rgba(127,127,127,.14))' : 'transparent',
        color: 'inherit',
        fontSize: 12,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }),
      dot: (on) => ({
        width: 7,
        height: 7,
        borderRadius: 4,
        background: on ? 'var(--accent, #4FD1D9)' : 'rgba(127,127,127,.6)',
      }),
      panel: {
        position: 'absolute',
        bottom: 38,
        left: 0,
        width: 340,
        maxHeight: 420,
        overflow: 'auto',
        padding: 12,
        borderRadius: 12,
        border: '1px solid var(--border, rgba(127,127,127,.35))',
        background: 'var(--surface, #1b1b1d)',
        color: 'inherit',
        boxShadow: '0 12px 32px rgba(0,0,0,.35)',
        zIndex: 40,
        fontSize: 12,
      },
      row: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' },
      preset: { display: 'flex', gap: 6, flexWrap: 'wrap', margin: '6px 0 8px' },
      btn: (primary) => ({
        height: 26,
        padding: '0 10px',
        borderRadius: 13,
        border: '1px solid var(--border, rgba(127,127,127,.35))',
        background: primary ? 'var(--accent, #4FD1D9)' : 'transparent',
        color: primary ? '#0b0b0c' : 'inherit',
        fontSize: 12,
        cursor: 'pointer',
      }),
      hint: { opacity: 0.66, fontSize: 11, lineHeight: 1.45 },
      bundle: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', borderTop: '1px solid rgba(127,127,127,.14)' },
      name: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      meta: { opacity: 0.6, fontSize: 11, whiteSpace: 'nowrap' },
    }

    function GateChip(props) {
      const t = props.t
      const api = props.api
      const sessionId = resolveSessionId(props)
      const [open, setOpen] = React.useState(false)
      const [catalog, setCatalog] = React.useState(null)
      const [selection, setSelection] = React.useState({ mode: 'all', bundles: [] })
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState('')
      const [failure, setFailure] = React.useState('')
      const wrapRef = React.useRef(null)

      const load = function () {
        Promise.all([api.getCatalog(), api.getSession(sessionId)])
          .then(function (results) {
            setCatalog(results[0])
            setSelection(results[1].selection)
            setFailure('')
          })
          .catch(function (error) {
            setFailure(String((error && error.message) || error))
          })
      }

      React.useEffect(function () {
        load()
      }, [sessionId])

      React.useEffect(
        function () {
          if (!open) return undefined
          const onDown = function (event) {
            if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false)
          }
          document.addEventListener('mousedown', onDown)
          return function () {
            document.removeEventListener('mousedown', onDown)
          }
        },
        [open],
      )

      const bundles = (catalog && catalog.bundles) || []
      const selectedCount =
        selection.mode === 'all'
          ? bundles.filter((b) => b.live > 0).length
          : selection.mode === 'none'
            ? 0
            : selection.bundles.filter((id) => bundles.some((b) => b.id === id)).length
      const liveBundles = bundles.filter((b) => b.live > 0)
      const visibleTools =
        selection.mode === 'all'
          ? (catalog && catalog.totalTools) || 0
          : selection.mode === 'none'
            ? (catalog && catalog.builtin) || 0
            : (catalog &&
                liveBundles
                  .filter((b) => selection.bundles.includes(b.id))
                  .reduce((acc, b) => acc + b.live, catalog.builtin)) ||
              0

      const toggle = function (bundleId) {
        const next = new Set(selection.mode === 'custom' ? selection.bundles : [])
        if (next.has(bundleId)) next.delete(bundleId)
        else next.add(bundleId)
        setSelection({ mode: 'custom', bundles: [...next] })
      }

      const apply = function () {
        if (busy) return
        setBusy(true)
        setMessage('')
        setFailure('')
        const request = sessionId
          ? api.setSelection(sessionId, selection)
          : api.setDefault(selection).then(function (result) {
              setSelection(result.selection)
              return result
            })
        request
          .then(function () {
            setMessage(t('applied'))
            setOpen(false)
            load()
          })
          .catch(function (error) {
            setFailure(String((error && error.message) || error))
          })
          .then(function () {
            setBusy(false)
          })
      }

      const label = selection.mode === 'none' ? t('chipNone') : t('chip', 'Tools {visible}/{total}')
        .replace('{visible}', String(visibleTools))
        .replace('{total}', String((catalog && catalog.totalTools) || 0))

      return h(
        'div',
        { ref: wrapRef, style: styles.wrap },
        h(
          'button',
          {
            type: 'button',
            style: styles.chip(open),
            title: t('title'),
            onClick: function () {
              setOpen(!open)
            },
          },
          h('span', { style: styles.dot(selection.mode !== 'none') }),
          h('span', null, catalog ? label : '…'),
        ),
        open
          ? h(
              'div',
              { style: styles.panel },
              h('div', { style: { fontWeight: 600, marginBottom: 2 } }, t('title')),
              h('div', { style: styles.hint }, t('subtitle')),
              h(
                'div',
                { style: styles.preset },
                h(
                  'button',
                  { type: 'button', style: styles.btn(selection.mode === 'all'), onClick: () => setSelection({ mode: 'all', bundles: [] }) },
                  t('all'),
                ),
                h(
                  'button',
                  { type: 'button', style: styles.btn(selection.mode === 'none'), onClick: () => setSelection({ mode: 'none', bundles: [] }) },
                  t('none'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: styles.btn(selection.mode === 'custom'),
                    onClick: () => setSelection({ mode: 'custom', bundles: bundles.filter((b) => b.live > 0).map((b) => b.id) }),
                  },
                  t('custom'),
                ),
              ),
              catalog
                ? h(
                    'div',
                    null,
                    liveBundles.length === 0 ? h('div', { style: styles.hint }, t('empty')) : null,
                    liveBundles.map(function (bundle) {
                      const checked =
                        selection.mode === 'all' || (selection.mode === 'custom' && selection.bundles.includes(bundle.id))
                      return h(
                        'label',
                        { key: bundle.id, style: styles.bundle },
                        h('input', {
                          type: 'checkbox',
                          checked: checked,
                          disabled: selection.mode !== 'custom',
                          onChange: function () {
                            toggle(bundle.id)
                          },
                        }),
                        h('span', { style: styles.name, title: bundle.id }, bundle.id),
                        h('span', { style: styles.meta }, bundle.live + ' · ≈' + formatTokens(bundle.tokens)),
                      )
                    }),
                    h(
                      'div',
                      { style: { ...styles.row, ...styles.hint, borderTop: '1px solid rgba(127,127,127,.14)', marginTop: 4 } },
                      h('span', null, t('builtin') + ': ' + ((catalog && catalog.builtin) || 0) + ' ' + t('noneFound')),
                    ),
                    h(
                      'div',
                      { style: styles.hint },
                      t('cost', '{count} tools · ≈{tokens} tokens/request')
                        .replace('{count}', String(visibleTools))
                        .replace('{tokens}', formatTokens(selection.mode === 'none' ? 0 : (catalog && catalog.totalTokens) || 0)),
                    ),
                  )
                : h('div', { style: styles.hint }, '…'),
              failure ? h('div', { style: { ...styles.hint, color: '#e06c75' } }, t('error', 'Failed: {error}').replace('{error}', failure)) : null,
              message ? h('div', { style: styles.hint }, message) : null,
              sessionId ? null : h('div', { style: styles.hint }, t('nextSession')),
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 } },
                h('button', { type: 'button', style: styles.btn(false), onClick: () => setOpen(false) }, '✕'),
                h('button', { type: 'button', style: styles.btn(true), disabled: busy, onClick: apply }, busy ? t('applying') : t('apply')),
              ),
            )
          : null,
      )
    }

    return {
      inject: ['slots', 'connection', 'locale'],
      apply(ctx) {
        const t = makeT(ctx)
        const api = makeApi(ctx)
        ctx.slots.inject('conversation.input.left', function () {
          return ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'tool-gate',
              order: 45,
              label: function () {
                return t('chip', 'Tools {visible}/{total}').replace('{visible}', '?').replace('{total}', '?')
              },
            },
            function (props) {
              return h(GateChip, { ...props, api: api, t: t })
            },
          )
        })
      },
    }
  },
})
