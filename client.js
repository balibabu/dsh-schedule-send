window.__ModuleLoader__.load({
  id: 'dsh-schedule-send',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const { createElement: h, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } = React

    const CSS = `
.dsss-glass{box-sizing:border-box;color-scheme:dark;color:#f5f5f7;border:1px solid rgba(255,255,255,.09);
  background:linear-gradient(135deg,rgba(255,255,255,.07),rgba(255,255,255,.01) 45%,rgba(255,255,255,.03)),rgba(14,14,18,.76);
  -webkit-backdrop-filter:blur(28px) saturate(180%);backdrop-filter:blur(28px) saturate(180%);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.09),0 8px 24px rgba(0,0,0,.4)}
.dsss-pop{position:fixed;z-index:1200;width:256px;max-width:calc(100vw - 32px);padding:12px;border-radius:26px;transform-origin:bottom left;animation:dsss-in .2s cubic-bezier(.2,.9,.3,1.25)}
@keyframes dsss-in{from{opacity:0;transform:scale(.9)}}
.dsss-head{font-size:12px;line-height:16px;padding:0 4px 8px;color:rgba(235,235,245,.6)}
.dsss-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.dsss-chip,.dsss-go,.dsss-x,.dsss-trigger{font:inherit;cursor:pointer;padding:0;border:0;color:inherit;transition:background .15s,transform .1s}
.dsss-chip,.dsss-go,.dsss-input{height:38px;border-radius:19px;font-size:13px;font-variant-numeric:tabular-nums}
.dsss-chip,.dsss-x{background:rgba(255,255,255,.07)}
.dsss-chip:hover:enabled,.dsss-x:hover:enabled{background:rgba(255,255,255,.14)}
.dsss-input{box-sizing:border-box;width:100%;margin-top:8px;padding:0 12px;border:1px solid rgba(255,255,255,.09);background:rgba(0,0,0,.35);color:inherit;font-family:inherit}
.dsss-go{width:100%;margin-top:8px;font-weight:600}
.dsss-go,.dsss-chip[aria-pressed="true"],.dsss-chip[aria-pressed="true"]:hover:enabled{background:#0a6fdb;color:#fff}
.dsss-chip:active:enabled,.dsss-go:active:enabled,.dsss-x:active:enabled{transform:scale(.94)}
.dsss-chip:disabled,.dsss-go:disabled,.dsss-x:disabled{opacity:.4;cursor:default}
.dsss-trigger{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary)}
.dsss-trigger:hover:enabled,.dsss-trigger[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover)}
.dsss-trigger:disabled{opacity:.4;cursor:not-allowed}
.dsss-chip:focus-visible,.dsss-go:focus-visible,.dsss-input:focus-visible,.dsss-x:focus-visible,.dsss-trigger:focus-visible{outline:2px solid #0a84ff;outline-offset:2px}
.dsss-card{display:flex;align-items:center;gap:8px;width:fit-content;max-width:100%;min-height:40px;margin-left:auto;padding:5px 5px 5px 14px;border-radius:22px;font-size:13px;line-height:18px}
.dsss-card--plain{padding-right:14px}
.dsss-text{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dsss-time{flex:none;font-size:12px;white-space:nowrap;color:rgba(235,235,245,.6)}
.dsss-x{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:50%}
.dsss-error{color:#ff6961}
[data-chat-flow-kind="command"]:has([data-ss-gone]){margin-top:0!important}
@media (prefers-reduced-motion:reduce){.dsss-pop{animation:none}.dsss-chip,.dsss-go,.dsss-x{transition:none}}
@media (prefers-reduced-transparency:reduce){.dsss-glass{background:#1c1c1e;backdrop-filter:none;-webkit-backdrop-filter:none}}
`

    const PRESETS = [['30m', 30], ['1hr', 60], ['2hr', 120], ['3hr', 180], ['4hr', 240], ['5hr', 300]]

    // Server replies that mean there is nothing left to cancel.
    const GONE = /left the queue|no longer queued/i

    // True once the message is in the chat, or the log shows this send was cancelled.
    function isFinished(snapshot, id) {
      return id !== undefined && Array.from(snapshot.nodes.values()).some(({ kind, data }) => {
        if (data?.source?.rpcId === id) return true
        if (kind !== 'command' || data?.name !== 'schedule-send-cancel') return false
        if (data.outcome?.kind !== 'success' && !GONE.test(data.outcome?.text ?? '')) return false
        try { return JSON.parse(data.args).id === id } catch { return false }
      })
    }

    // Sent, but still waiting for the current reply to finish.
    function isQueued(inbox, id) {
      return id !== undefined && [...(inbox?.['next-turn'] ?? []), ...(inbox?.['next-step'] ?? [])]
        .some(message => message.source?.rpcId === id)
    }

    function installStyles(ctx) {
      const tag = document.createElement('style')
      tag.textContent = CSS
      document.head.appendChild(tag)
      if (typeof ctx.effect === 'function') ctx.effect(() => () => { tag.remove() })
    }

    // An invisible marker: the CSS above uses it to collapse the whole chat row.
    function Gone() {
      return h('span', { 'data-ss-gone': '', hidden: true })
    }

    function AlarmClockIcon({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { flex: 'none', display: 'block' },
      },
      h('circle', { cx: 8, cy: 8.6, r: 5.1 }),
      h('path', { d: 'M8 5.7v3l1.9 1.2' }),
      h('path', { d: 'M4.3 2.7 3 4M11.7 2.7 13 4' }),
      )
    }

    function useAnchoredAbove(open, anchorRef, panelRef) {
      const [position, setPosition] = useState(null)
      useLayoutEffect(() => {
        if (!open) {
          setPosition(null)
          return undefined
        }
        const place = () => {
          const anchor = anchorRef.current
          if (anchor === null) return
          const rect = anchor.getBoundingClientRect()
          const width = panelRef.current === null ? 0 : panelRef.current.offsetWidth
          const height = panelRef.current === null ? 0 : panelRef.current.offsetHeight
          let left = rect.left
          if (width > 0) left = Math.min(Math.max(left, 16), window.innerWidth - width - 16)
          let top = rect.top - 8 - height
          if (height > 0) top = Math.max(top, 16)
          setPosition({ left, top })
        }
        place()
        window.addEventListener('scroll', place, true)
        window.addEventListener('resize', place)
        const panel = panelRef.current
        let observer
        if (typeof ResizeObserver !== 'undefined' && panel !== null) {
          observer = new ResizeObserver(place)
          observer.observe(panel)
        }
        return () => {
          window.removeEventListener('scroll', place, true)
          window.removeEventListener('resize', place)
          if (observer !== undefined) observer.disconnect()
        }
      }, [open, anchorRef, panelRef])
      return position
    }

    function useOutsideDismiss(rootRef, open, close, portalRef) {
      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = event => {
          const target = event.target
          if (!(target instanceof Node)) return
          if (rootRef.current !== null && rootRef.current.contains(target)) return
          if (portalRef.current !== null && portalRef.current.contains(target)) return
          close()
        }
        document.addEventListener('pointerdown', onPointerDown)
        return () => { document.removeEventListener('pointerdown', onPointerDown) }
      }, [rootRef, open, close, portalRef])
    }

    function localInputValue(epoch) {
      const date = new Date(epoch)
      const pad = value => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
        + `T${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function parseLocalInput(value) {
      if (typeof value !== 'string' || value === '') return Number.NaN
      const epoch = new Date(value).getTime()
      return Number.isFinite(epoch) ? epoch : Number.NaN
    }

    function formatTime(epoch) {
      const date = new Date(epoch)
      const today = date.toDateString() === new Date().toDateString()
      try {
        return new Intl.DateTimeFormat(undefined, {
          hour: 'numeric', minute: '2-digit', ...(today ? {} : { month: 'short', day: 'numeric' }),
        }).format(date)
      } catch {
        return date.toISOString()
      }
    }

    function browserTimeZone() {
      try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
        return typeof zone === 'string' && zone !== '' ? zone : undefined
      } catch {
        return undefined
      }
    }

    function mintId() {
      const cryptoApi = globalThis.crypto
      if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
      return `ss-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
    }

    function parseArgs(rawArgs) {
      if (typeof rawArgs !== 'string') return undefined
      try {
        const value = JSON.parse(rawArgs)
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
        if (typeof value.id !== 'string' || !Number.isSafeInteger(value.at) || typeof value.text !== 'string') return undefined
        return { id: value.id, at: value.at, text: value.text }
      } catch {
        return undefined
      }
    }

    function previewOf(text) {
      const line = text.split('\n').map(part => part.trim()).find(part => part !== '') ?? ''
      return line.length > 140 ? `${line.slice(0, 140)}…` : line
    }

    async function runCommand(ctx, sessionId, line) {
      try {
        const result = await ctx.remote.commands.execute(sessionId, line, [])
        if (result === null || typeof result !== 'object') {
          return { ok: false, message: 'command execution is unavailable' }
        }
        if (result.ok !== true) {
          const failure = result.error ?? {}
          return { ok: false, message: failure.message || failure.code || 'command failed' }
        }
        const execution = result.value
        if (execution === undefined || execution === null) return { ok: false, message: 'unknown command' }
        const outcome = execution.result
        if (outcome !== undefined && outcome !== null && outcome.kind === 'success') {
          return { ok: true, text: outcome.text ?? '' }
        }
        return { ok: false, message: (outcome === null || outcome === undefined ? '' : outcome.text) || 'command failed' }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    }

    function ScheduleSendControl(props) {
      const readInput = typeof props.useInput === 'function' ? props.useInput : null
      const inputActions = props.inputActions
      const scheduleSend = typeof props.scheduleSend === 'function' ? props.scheduleSend : null
      const draft = readInput === null ? '' : readInput(snapshot => snapshot.draft)
      const attachmentIds = readInput === null ? [] : readInput(snapshot => snapshot.attachmentIds)
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [picked, setPicked] = useState(Number.NaN)
      const [choice, setChoice] = useState('')
      const rootRef = useRef(null)
      const triggerRef = useRef(null)
      const panelRef = useRef(null)

      const panelPosition = useAnchoredAbove(open, triggerRef, panelRef)
      const close = useCallback(() => { setOpen(false) }, [])
      useOutsideDismiss(rootRef, open, close, panelRef)

      const hasAttachments = Array.isArray(attachmentIds) && attachmentIds.length > 0
      const empty = draft.trim() === ''
      const disabled = empty || hasAttachments || scheduleSend === null

      useEffect(() => {
        if (!open) return undefined
        const onKeyDown = event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          setOpen(false)
          if (triggerRef.current !== null) triggerRef.current.focus()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => { document.removeEventListener('keydown', onKeyDown) }
      }, [open])

      useEffect(() => {
        if (open && disabled && !busy) setOpen(false)
      }, [open, disabled, busy])

      const valid = picked > Date.now()
      const pick = (label, epoch) => {
        setChoice(label)
        setPicked(epoch)
        setError('')
      }

      const schedule = async () => {
        if (busy || scheduleSend === null) return
        if (!(picked > Date.now())) {
          setError('Pick a future time')
          return
        }
        setBusy(true)
        setError('')
        try {
          const zone = browserTimeZone()
          const result = await scheduleSend({
            v: 1,
            id: mintId(),
            at: picked,
            text: draft,
            ...(zone === undefined ? {} : { tz: zone }),
          })
          if (!result.ok) {
            setError(result.message || 'Could not schedule')
            return
          }
          if (typeof inputActions?.setDraft === 'function') inputActions.setDraft('')
          setOpen(false)
        } finally {
          setBusy(false)
        }
      }

      const title = scheduleSend === null
        ? 'Scheduled send is unavailable'
        : hasAttachments ? 'Attachments are not supported yet'
        : empty ? 'Write the message first' : 'Schedule send'

      return h('div', { ref: rootRef, style: { position: 'relative', display: 'inline-flex' } },
        h('button', {
          ref: triggerRef,
          type: 'button',
          className: 'dsss-trigger',
          'aria-label': 'Schedule send',
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          title,
          disabled,
          onClick: () => { pick('', Number.NaN); setOpen(value => !value) },
        }, h(AlarmClockIcon, { size: 16 })),
        open ? createPortal(
          h('div', {
            ref: panelRef,
            role: 'dialog',
            'aria-label': 'Schedule send',
            className: 'dsss-glass dsss-pop',
            style: panelPosition === null ? { left: 0, top: 0, visibility: 'hidden' } : panelPosition,
          },
          h('div', { className: 'dsss-head' }, 'Send in'),
          h('div', { className: 'dsss-grid' }, PRESETS.map(([label, minutes]) => h('button', {
            key: label,
            type: 'button',
            className: 'dsss-chip',
            disabled: busy,
            'aria-pressed': choice === label,
            onClick: () => { pick(label, Date.now() + minutes * 60_000) },
          }, label))),
          h('input', {
            type: 'datetime-local',
            className: 'dsss-input',
            'aria-label': 'Custom time',
            value: Number.isFinite(picked) ? localInputValue(picked) : '',
            min: localInputValue(Date.now()),
            onChange: event => { pick('', parseLocalInput(event.target.value)) },
          }),
          h('button', {
            type: 'button',
            className: 'dsss-go',
            disabled: !valid || busy,
            onClick: () => { void schedule() },
          }, busy ? 'Scheduling…' : 'Schedule'),
          error === '' && (valid || !Number.isFinite(picked)) ? null
            : h('div', { className: 'dsss-head dsss-error', role: 'alert', style: { padding: '8px 4px 0' } }, error || 'Pick a future time'),
          ), document.body) : null,
      )
    }

    function ScheduleSendCard(props) {
      const node = props.node
      const scheduleCancel = typeof props.scheduleCancel === 'function' ? props.scheduleCancel : null
      const rawArgs = node?.args ?? node?.rawInput ?? node?.input
      const payload = useMemo(() => parseArgs(rawArgs), [rawArgs])
      const id = payload?.id
      const at = payload?.at
      const [phase, setPhase] = useState('idle')
      const [message, setMessage] = useState('')
      const [due, setDue] = useState(false)

      // Read from the conversation itself, so the answer survives reloads.
      const canDetect = typeof props.useChat === 'function'
      const finished = canDetect ? props.useChat(snapshot => isFinished(snapshot, id)) : false
      const queued = typeof props.useProjection === 'function'
        ? props.useProjection('inbox', inbox => isQueued(inbox, id))
        : false

      useEffect(() => {
        if (at === undefined) return undefined
        const wait = Math.min(Math.max(at + 10_000 - Date.now(), 0), 2 ** 31 - 1)
        const timer = setTimeout(() => { setDue(true) }, wait)
        return () => { clearTimeout(timer) }
      }, [at])

      if (payload === undefined) return null
      if (finished || queued || phase === 'gone' || (!canDetect && due)) return h(Gone)

      const failed = node?.outcome?.kind === 'error'
      const canCancel = node?.outcome?.kind === 'success'
      const cancel = async () => {
        if (scheduleCancel === null) return
        setPhase('busy')
        const result = await scheduleCancel(payload.id)
        if (result.ok || GONE.test(result.message ?? '')) {
          setPhase('gone')
          return
        }
        setMessage(result.message ?? '')
        setPhase('failed')
      }
      const note = failed ? (node.outcome.text || 'Not scheduled')
        : phase === 'failed' ? 'Couldn’t cancel'
        : due ? 'Sending…' : formatTime(payload.at)

      return h('div', { className: `dsss-glass dsss-card${canCancel ? '' : ' dsss-card--plain'}` },
        h(AlarmClockIcon, { size: 14 }),
        h('span', { className: 'dsss-text', title: payload.text }, previewOf(payload.text)),
        h('span', {
          className: failed || phase === 'failed' ? 'dsss-time dsss-error' : 'dsss-time',
          title: message || undefined,
        }, note),
        canCancel
          ? h('button', {
            type: 'button',
            className: 'dsss-x',
            'aria-label': 'Cancel scheduled send',
            title: 'Cancel',
            disabled: phase === 'busy',
            onClick: cancel,
          }, h('svg', { viewBox: '0 0 16 16', width: 12, height: 12, stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true },
            h('path', { d: 'M4 4l8 8M12 4l-8 8' })))
          : null,
      )
    }

    function ScheduleCancelCard(props) {
      const outcome = props.node?.outcome
      if (outcome?.kind !== 'error' || GONE.test(outcome.text ?? '')) return h(Gone)
      return h('div', { className: 'dsss-glass dsss-card dsss-card--plain dsss-error' }, outcome.text || 'Couldn’t cancel')
    }

    return {
      inject: ['slots', 'remote', 'remote.commands'],
      apply(ctx) {
        installStyles(ctx)
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'schedule-send',
          order: 10,
          inject: sessionId => ({
            scheduleSend: payload => runCommand(ctx, sessionId, `/schedule-send ${JSON.stringify(payload)}`),
          }),
        }, ScheduleSendControl))

        ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
          name: 'conversation.chat.commandview',
          key: 'schedule-send',
          inject: sessionId => ({
            scheduleCancel: id => runCommand(ctx, sessionId, `/schedule-send-cancel ${JSON.stringify({ v: 1, id })}`),
          }),
        }, ScheduleSendCard))

        ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
          name: 'conversation.chat.commandview',
          key: 'schedule-send-cancel',
        }, ScheduleCancelCard))
      },
    }
  },
})