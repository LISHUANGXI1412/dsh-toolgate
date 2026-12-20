/**
 * 选择状态：全局默认 + 按会话覆盖。
 * 文件：<DSH_HOME>/tool-gate/state.json
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const MODES = ['all', 'none', 'custom']

export function emptyState() {
  return { version: 1, default: { mode: 'all', bundles: [] }, defaultExplicit: false, sessions: {}, updatedAt: null }
}

export function normalizeSelection(input, fallback = { mode: 'all', bundles: [] }) {
  if (!input || typeof input !== 'object') return { ...fallback, bundles: [...(fallback.bundles ?? [])] }
  const mode = MODES.includes(input.mode) ? input.mode : fallback.mode
  const bundles = Array.isArray(input.bundles)
    ? [...new Set(input.bundles.filter((id) => typeof id === 'string' && id !== ''))].sort()
    : [...(fallback.bundles ?? [])]
  return { mode, bundles: mode === 'custom' ? bundles : mode === 'all' ? [] : bundles }
}

export function normalizeState(input) {
  const base = emptyState()
  if (!input || typeof input !== 'object') return base
  const state = {
    version: 1,
    default: normalizeSelection(input.default, base.default),
    defaultExplicit: input.defaultExplicit === true,
    sessions: {},
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : null,
  }
  if (input.sessions && typeof input.sessions === 'object') {
    for (const [sessionId, selection] of Object.entries(input.sessions)) {
      if (typeof sessionId !== 'string' || sessionId === '') continue
      state.sessions[sessionId] = normalizeSelection(selection, state.default)
    }
  }
  return state
}

export class StateFile {
  constructor(home) {
    this.dir = join(home, 'tool-gate')
    this.file = join(this.dir, 'state.json')
    this.state = emptyState()
    this.error = null
  }

  load() {
    try {
      this.state = normalizeState(JSON.parse(readFileSync(this.file, 'utf8')))
      this.error = null
    } catch (cause) {
      this.state = emptyState()
      this.error = cause && cause.code === 'ENOENT' ? null : String(cause && cause.message ? cause.message : cause)
    }
    return this.state
  }

  save() {
    this.state.updatedAt = new Date().toISOString()
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      writeFileSync(tmp, JSON.stringify(this.state, null, 2))
      renameSync(tmp, this.file)
      this.error = null
    } catch (cause) {
      this.error = String(cause && cause.message ? cause.message : cause)
    }
    return this.state
  }

  /** 会话没记录过 → 用全局默认。 */
  resolve(sessionId) {
    if (sessionId && this.state.sessions[sessionId]) return this.state.sessions[sessionId]
    return this.state.default
  }

  setSession(sessionId, selection) {
    if (!sessionId) return this.resolve(sessionId)
    this.state.sessions[sessionId] = normalizeSelection(selection, this.state.default)
    this.save()
    return this.state.sessions[sessionId]
  }

  setDefault(selection) {
    this.state.default = normalizeSelection(selection, this.state.default)
    this.state.defaultExplicit = true
    this.save()
    return this.state.default
  }

  /** 会话历史无限增长不健康：超过 200 条丢最旧的。 */
  prune(limit = 200) {
    const ids = Object.keys(this.state.sessions)
    if (ids.length <= limit) return
    for (const id of ids.slice(0, ids.length - limit)) delete this.state.sessions[id]
    this.save()
  }
}
