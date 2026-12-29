import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'dsh-schedule-send'

export const inject = ['commands']

const STORE_VERSION = 1
const MAX_TEXT = 20_000
const SWEEP_INTERVAL_MS = 5_000
const STARTUP_DELAY_MS = 3_000
const MAX_ATTEMPTS = 60
const RETRY_BASE_MS = 5_000
const RETRY_MAX_MS = 60_000
const KEEP_TERMINAL_RECORDS = 50
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const MISSING_SESSION = /not found|no longer exists|does not exist/i

function queueFile() {
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'schedule-send', 'queue.json')
}

function messageOf(error) {
  if (error instanceof Error) return error.message
  if (error !== null && typeof error === 'object' && typeof error.message === 'string') return error.message
  try {
    return String(error)
  } catch {
    return 'unrenderable thrown value'
  }
}

function formatInstant(epoch, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(timeZone === undefined ? {} : { timeZone }),
    }).format(new Date(epoch))
  } catch {
    return new Date(epoch).toISOString()
  }
}

function validTimeZone(value) {
  if (typeof value !== 'string' || value === '') return undefined
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return value
  } catch {
    return undefined
  }
}

function parseSendPayload(rawInput) {
  let value
  try {
    value = JSON.parse(rawInput.trim())
  } catch {
    return { error: 'The scheduled send payload is not valid JSON.' }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'The scheduled send payload must be an object.' }
  }
  if (value.v !== 1) return { error: 'Unsupported scheduled send payload version.' }
  if (typeof value.id !== 'string' || !ID_PATTERN.test(value.id)) {
    return { error: 'The scheduled send id is invalid.' }
  }
  if (!Number.isSafeInteger(value.at)) return { error: 'The scheduled time is invalid.' }
  if (typeof value.text !== 'string') return { error: 'The scheduled message is invalid.' }
  if (value.tz !== undefined && typeof value.tz !== 'string') {
    return { error: 'The client time zone is invalid.' }
  }
  return { id: value.id, at: value.at, text: value.text, tz: value.tz }
}

function parseCancelPayload(rawInput) {
  let value
  try {
    value = JSON.parse(rawInput.trim())
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (value.v !== 1) return undefined
  return typeof value.id === 'string' && ID_PATTERN.test(value.id) ? value.id : undefined
}

async function writeAtomic(file, content) {
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, content, 'utf8')
  await rename(temporary, file)
}

class QueueStore {
  constructor(ctx, file) {
    this.ctx = ctx
    this.file = file
    this.state = { version: STORE_VERSION, sends: [] }
    this.ready = false
    this.loading = undefined
    this.writing = Promise.resolve()
  }

  async load() {
    if (this.ready) return
    this.loading ??= this.#load()
    await this.loading
  }

  async #load() {
    try {
      await mkdir(dirname(this.file), { recursive: true })
      let text
      try {
        text = await readFile(this.file, 'utf8')
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
        return
      }
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        await this.#quarantine(error)
        return
      }
      this.state = normalizeQueueState(parsed)
    } catch (error) {
      this.ctx.logger.warn(`schedule-send: could not read the queue: ${messageOf(error)}`)
    } finally {
      this.ready = true
    }
  }

  async #quarantine(error) {
    const target = `${this.file}.corrupt-${Date.now()}`
    try {
      await rename(this.file, target)
      this.ctx.logger.warn(`schedule-send: the queue was unreadable (${messageOf(error)}); moved to ${target}`)
    } catch (moveError) {
      this.ctx.logger.warn(`schedule-send: the queue was unreadable and could not be moved: ${messageOf(moveError)}`)
    }
  }

  save() {
    this.prune()
    const snapshot = JSON.stringify(this.state)
    this.writing = this.writing
      .then(() => writeAtomic(this.file, `${snapshot}\n`))
      .catch((error) => {
        this.ctx.logger.warn(`schedule-send: could not write the queue: ${messageOf(error)}`)
      })
    return this.writing
  }

  prune() {
    const terminal = this.state.sends.filter(record => record.status !== 'pending' && record.status !== 'delivering')
    if (terminal.length <= KEEP_TERMINAL_RECORDS) return
    const excess = terminal.length - KEEP_TERMINAL_RECORDS
    const removed = new Set(terminal.slice(0, excess).map(record => record.id))
    this.state.sends = this.state.sends.filter(record => !removed.has(record.id))
  }

  find(id) {
    return this.state.sends.find(record => record.id === id)
  }

  due(now) {
    return this.state.sends
      .filter(record => record.status === 'pending'
        && record.at <= now
        && (record.nextAttemptAt === undefined || record.nextAttemptAt <= now))
      .sort((left, right) => left.at - right.at)
  }

  add(record) {
    this.state.sends.push(record)
  }
}

function normalizeQueueState(parsed) {
  const state = { version: STORE_VERSION, sends: [] }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.sends)) return state
  for (const value of parsed.sends) {
    if (value === null || typeof value !== 'object') continue
    if (typeof value.id !== 'string' || !ID_PATTERN.test(value.id)) continue
    if (typeof value.sessionId !== 'string' || value.sessionId === '') continue
    if (!Number.isSafeInteger(value.at)) continue
    if (typeof value.text !== 'string' || value.text === '') continue
    const status = value.status === 'cancelled' || value.status === 'failed' || value.status === 'delivered'
      ? value.status
      : 'pending'
    state.sends.push({
      id: value.id,
      sessionId: value.sessionId,
      at: value.at,
      text: value.text,
      ...(typeof value.tz === 'string' && value.tz !== '' ? { tz: value.tz } : {}),
      createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date().toISOString(),
      status,
      attempts: Number.isSafeInteger(value.attempts) && value.attempts >= 0 ? value.attempts : 0,
      ...(Number.isSafeInteger(value.nextAttemptAt) ? { nextAttemptAt: value.nextAttemptAt } : {}),
      ...(typeof value.lastError === 'string' ? { lastError: value.lastError } : {}),
      ...(typeof value.deliveredAt === 'string' ? { deliveredAt: value.deliveredAt } : {}),
    })
  }
  return state
}

async function deliver(ctx, store, record) {
  const controller = ctx.get('sessionController')
  if (controller === undefined || typeof controller.prompt !== 'function') {
    ctx.logger.warn('schedule-send: ctx.sessionController is unavailable; scheduled sends stay queued')
    return
  }
  record.status = 'delivering'
  await store.save()
  try {
    await controller.prompt({
      requestId: record.id,
      sessionId: record.sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: record.text }],
      ...(record.tz === undefined ? {} : { clientTimeZone: record.tz }),
    }, new AbortController().signal)
    record.status = 'delivered'
    record.deliveredAt = new Date().toISOString()
    delete record.nextAttemptAt
    delete record.lastError
    await store.save()
    ctx.logger.info(`schedule-send: delivered "${record.id}" to session "${record.sessionId}"`)
    try {
      const agent = ctx.get('agents')?.get(record.sessionId)
      if (agent !== undefined) await ctx.get('sessions')?.flush(agent.session)
    } catch (error) {
      ctx.logger.warn(`schedule-send: flush after delivery failed: ${messageOf(error)}`)
    }
  } catch (error) {
    const missing = error?.code === 'session/not-found' || MISSING_SESSION.test(messageOf(error))
    record.attempts += 1
    record.lastError = messageOf(error)
    if (missing || record.attempts >= MAX_ATTEMPTS) {
      record.status = 'failed'
      delete record.nextAttemptAt
      ctx.logger.warn(`schedule-send: giving up on "${record.id}": ${record.lastError}`)
    } else {
      record.status = 'pending'
      record.nextAttemptAt = Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * record.attempts)
      ctx.logger.warn(`schedule-send: delivery of "${record.id}" failed (attempt ${record.attempts}): ${record.lastError}`)
    }
    await store.save()
  }
}

export function apply(ctx) {
  const store = new QueueStore(ctx, queueFile())
  let sweeping = false
  let disposed = false

  const sweep = async () => {
    if (disposed || sweeping || !store.ready) return
    sweeping = true
    try {
      const now = Date.now()
      for (const record of store.due(now)) {
        if (disposed) return
        await deliver(ctx, store, record)
      }
    } catch (error) {
      ctx.logger.warn(`schedule-send: sweep failed: ${messageOf(error)}`)
    } finally {
      sweeping = false
    }
  }

  ctx.effect(() => {
    const startup = setTimeout(() => { void sweep() }, STARTUP_DELAY_MS)
    const tick = setInterval(() => { void sweep() }, SWEEP_INTERVAL_MS)
    return () => {
      disposed = true
      clearTimeout(startup)
      clearInterval(tick)
    }
  }, 'schedule-send: delivery sweep')

  void store.load().then(() => {
    if (!disposed) void sweep()
  })

  ctx.effect(() => {
    const disposeSend = ctx.commands.register({
      name: 'schedule-send',
      description: 'Queue the current composer message for later delivery into this conversation.',
      handler: async ({ agent, rawInput }) => {
        if (agent === undefined || agent.session === undefined) {
          return { kind: 'error', text: 'Scheduling needs a live conversation.' }
        }
        const payload = parseSendPayload(rawInput)
        if (payload.error !== undefined) return { kind: 'error', text: payload.error }
        if (payload.at <= Date.now()) {
          return { kind: 'error', text: 'The scheduled time must be strictly in the future.' }
        }
        if (payload.text.trim() === '') {
          return { kind: 'error', text: 'The message to schedule must not be empty.' }
        }
        if (payload.text.length > MAX_TEXT) {
          return { kind: 'error', text: `The message must be at most ${MAX_TEXT} characters.` }
        }
        await store.load()
        const existing = store.find(payload.id)
        if (existing !== undefined) {
          return existing.sessionId === agent.session.id
            ? { kind: 'success', text: `Already scheduled for ${formatInstant(existing.at, existing.tz)}.` }
            : { kind: 'error', text: 'That scheduled send id is already in use.' }
        }
        const timeZone = validTimeZone(payload.tz)
        const record = {
          id: payload.id,
          sessionId: agent.session.id,
          at: payload.at,
          text: payload.text,
          ...(timeZone === undefined ? {} : { tz: timeZone }),
          createdAt: new Date().toISOString(),
          status: 'pending',
          attempts: 0,
        }
        store.add(record)
        await store.save()
        void sweep()
        return { kind: 'success', text: `Scheduled for ${formatInstant(record.at, record.tz)}.` }
      },
    })
    const disposeCancel = ctx.commands.register({
      name: 'schedule-send-cancel',
      description: 'Cancel one still-queued scheduled send.',
      handler: async ({ agent, rawInput }) => {
        const id = parseCancelPayload(rawInput)
        if (id === undefined) return { kind: 'error', text: 'The scheduled send id is invalid.' }
        await store.load()
        const record = store.find(id)
        if (record === undefined) {
          return { kind: 'error', text: 'That scheduled send is no longer queued; it may already have been sent.' }
        }
        if (agent !== undefined && record.sessionId !== agent.session.id) {
          return { kind: 'error', text: 'That scheduled send belongs to another conversation.' }
        }
        if (record.status === 'pending') {
          record.status = 'cancelled'
          record.cancelledAt = new Date().toISOString()
          await store.save()
          return { kind: 'success', text: `Cancelled the scheduled send for ${formatInstant(record.at, record.tz)}.` }
        }
        if (record.status === 'delivering') {
          return { kind: 'error', text: 'That scheduled send is being delivered right now and can no longer be cancelled.' }
        }
        return { kind: 'error', text: 'That scheduled send already left the queue.' }
      },
    })
    return () => {
      disposeSend()
      disposeCancel()
    }
  }, 'schedule-send: commands')
}