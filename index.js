/**
 * dsh-tool-gate — Host 半边。
 *
 * 只做一件事：按会话把「外部插件」的工具从模型可见集里裁掉。
 * 不碰 DSH 自带工具；无法归属的工具一律视为自带（宁可不省，不可误关）。
 *
 * 关键接口（harness 公开契约）：
 *   ctx.tools.getAll(scope?)             → 新版工具表（0.3.0-rc.1）；scope 省略 = 全局视图
 *   agent.ctx.tools.restrict({ deny })   → 作用域内的 deny 遮罩，返回 disposer
 *   ctx.on('tools/change')                → MCP 晚注册后重新应用
 *
 * 注意（新版 cordis / tools）：
 *   - 旧版 `ctx.tools.view()` 已不存在；读取工具表只走 `getAll(scope?)`，并保留旧入口作回退。
 *   - `getAll` 会解析当前 scope 选中的 root registry，也可能触发 cordis 的 inject 检查。
 *     因此 **绝不在 `agent/created` 等 agent 生命周期回调里同步调用它**：
 *     applyTo 只用缓存/静态目录算 deny 名单，工具表只在 RPC（catalogView/status）、
 *     tool_gate_status 执行时读取，或由延迟定时器异步刷新。
 *   - 所有读取都包在 try/catch 里：读不到 = 不裁（宁可不裁，也不能让会话起不来）。
 */
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'

import { deniedNames, groupTools, scanBundles, catalogSnapshot } from './lib/catalog.mjs'
import { StateFile, normalizeSelection } from './lib/store.mjs'
import { estimateTokens, formatTokens } from './lib/tokens.mjs'
import { createGateTools } from './lib/tools.mjs'

export const name = 'tool-gate'
export const inject = ['tools']

export const DEFAULTS = {
  defaultMode: 'all',
  defaultBundles: [],
  prefixes: { kaipai_: 'mcp:kaipai', 'mcp__kaipai__': 'mcp:kaipai' },
  alwaysAllow: ['tool_gate_status', 'tool_gate_apply'],
  warnOnSwitch: true,
}

const here = dirname(fileURLToPath(import.meta.url))

function dshHome() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

/**
 * 插件扫描根目录。
 * - 发布安装：本包位于 <profile>/node_modules/@lishuangxi/dsh-toolgate，往上就是 node_modules。
 * - 本地 link 安装：真实路径在工作区，Node 解析符号链接后看不到 profile；
 *   这时到 <DSH_HOME>/profiles/<profile>/node_modules 里找哪个含有本包。
 */
function resolveNodeModules() {
  const override = process.env.DSH_TOOL_GATE_NODE_MODULES
  if (override) return override
  const parts = here.split(sep)
  const index = parts.lastIndexOf('node_modules')
  if (index >= 0) return parts.slice(0, index + 1).join(sep)
  try {
    const profiles = join(dshHome(), 'profiles')
    for (const name of readdirSync(profiles)) {
      const candidate = join(profiles, name, 'node_modules')
      if (
        existsSync(join(candidate, '@lishuangxi', 'dsh-toolgate'))
        || existsSync(join(candidate, 'dsh-toolgate'))
        || existsSync(join(candidate, 'dsh-tool-gate'))
      ) return candidate
    }
  } catch {
    // 没有 profiles 目录
  }
  return join(here, 'node_modules')
}

const NODE_MODULES = resolveNodeModules()

function sessionKey(agent) {
  return agent?.session?.id ?? agent?.sessionId ?? agent?.id ?? null
}

function normalizeTools(value) {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (typeof item === 'string') return { name: item }
      if (item && typeof item === 'object' && typeof item.name === 'string') {
        return { name: item.name, description: item.description, parameters: item.parameters ?? item.inputSchema }
      }
      return null
    })
    .filter(Boolean)
}

function sameToolNames(a, b) {
  if (a.length !== b.length) return false
  const names = new Set(a.map((tool) => tool.name))
  for (const tool of b) if (!names.has(tool.name)) return false
  return true
}

export class GateRuntime {
  constructor({ ctx, config = {} }) {
    this.ctx = ctx
    this.config = { ...DEFAULTS, ...config }
    this.state = new StateFile(dshHome())
    this.state.load()
    // 配置里显式写了 defaultMode/defaultBundles 才作为新会话默认；面板 setDefault 之后以面板为准。
    this.configDefault =
      config.defaultMode !== undefined || config.defaultBundles !== undefined
        ? normalizeSelection(
            { mode: config.defaultMode, bundles: config.defaultBundles },
            { mode: Array.isArray(config.defaultBundles) && config.defaultBundles.length > 0 ? 'custom' : 'all', bundles: [] },
          )
        : null
    this.catalog = { bundles: [], prefixes: { ...this.config.prefixes } }
    this.agents = new Map()
    this.restrictions = new Map()
    this.lastError = null
    this.scannedAt = null
    // 最近一次成功读到的工具表（全局视图）。applyTo 只读它，绝不直接查注册表。
    this.toolsCache = []
    this.toolsSource = 'none'
    this.toolsCachedAt = null
    this.lastToolError = null
    this.refreshTimer = null
  }

  logger(level, message) {
    const fn = this.ctx?.logger?.[level]
    if (typeof fn === 'function') fn.call(this.ctx.logger, 'tool-gate: ' + message)
  }

  scan() {
    try {
      const bundles = scanBundles(NODE_MODULES)
      this.catalog = {
      bundles: bundles.filter((bundle) => !['@lishuangxi/dsh-toolgate', 'dsh-toolgate', 'dsh-tool-gate'].includes(bundle.id)),
      prefixes: { ...this.config.prefixes },
    }
      this.scannedAt = new Date().toISOString()
      this.lastError = null
    } catch (error) {
      this.lastError = String(error?.message ?? error)
      this.logger('warn', 'scan failed: ' + this.lastError)
    }
    return this.catalog
  }

  /**
   * 读某个 tools 服务当前可见的工具。
   * 优先新版 `getAll(scope?)`；scope 省略 = 全局（unscoped）视图，给 agent = 该 agent 的视图。
   * 保留旧版 `view()` / `schemas()` / `definitions()` / `list()` 作兼容回退。
   * 返回 null 表示没有读到（区别于合法空表）；任何异常都只记录、不外抛。
   */
  readTools(service, scope) {
    const tools = service?.tools ?? service
    if (!tools) return null
    if (typeof tools.getAll === 'function') {
      try {
        const all = tools.getAll(scope)
        if (Array.isArray(all)) return normalizeTools(all)
      } catch (error) {
        // 没有选中的 root（ToolRegistryUnavailableError）或注册表冲突（ToolCompositionError）：
        // 读不到就回退/不裁，绝不能把异常抛给事件分发或会话恢复路径。
        this.lastToolError = String(error?.message ?? error)
        this.logger('warn', 'tools.getAll failed: ' + this.lastToolError)
      }
    }
    if (typeof tools.view === 'function') {
      try {
        const view = tools.view.call(tools)
        if (view && view.visible instanceof Map) {
          return [...view.visible.values()].map((definition) => ({
            name: definition.name,
            description: definition.description,
            parameters: definition.parameters ?? definition.inputSchema,
          }))
        }
      } catch (error) {
        this.lastToolError = String(error?.message ?? error)
      }
    }
    for (const method of ['schemas', 'definitions', 'list']) {
      const fn = tools[method]
      if (typeof fn !== 'function') continue
      try {
        const normalized = normalizeTools(fn.call(tools))
        if (normalized.length > 0) return normalized
      } catch (error) {
        this.lastToolError = String(error?.message ?? error)
      }
    }
    return null
  }

  /** 取某个 scope 里可见的工具；取不到就返回空（空 = 什么都不裁）。 */
  liveTools(target, scope) {
    return this.readTools(target, scope) ?? []
  }

  /**
   * 刷新全局工具缓存。只应在 RPC（catalogView/status）、工具执行或延迟定时器里调用；
   * 不要在 agent 生命周期回调里同步调用。
   * @returns {{ tools: object[], changed: boolean } | null} null = 本次没读到（保留旧缓存）
   */
  refreshTools() {
    const tools = this.readTools(this.ctx, undefined)
    if (tools === null) return null
    const changed = !sameToolNames(this.toolsCache, tools)
    this.toolsCache = tools
    this.toolsSource = 'root'
    this.toolsCachedAt = new Date().toISOString()
    this.lastToolError = null
    return { tools, changed }
  }

  /** 延迟异步刷新（unref，不阻止进程退出）；失败被吞掉，只影响是否裁剪。 */
  scheduleRefresh(delay = 50) {
    if (this.refreshTimer) return
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      try {
        const refreshed = this.refreshTools()
        if (refreshed?.changed) this.reapplyAll()
      } catch (error) {
        this.lastToolError = String(error?.message ?? error)
      }
    }, delay)
    if (typeof this.refreshTimer.unref === 'function') this.refreshTimer.unref()
  }

  /**
   * applyTo 能安全使用的工具清单：缓存优先；缓存为空时退回静态扫描目录里的工具名。
   * 只读内存/已扫描目录，不触碰 cordis 服务解析，因此 agent/created 里也可安全调用。
   */
  knownTools() {
    if (this.toolsCache.length > 0) return this.toolsCache
    const names = new Set()
    for (const bundle of this.catalog.bundles ?? []) {
      for (const name of bundle.tools ?? []) names.add(name)
    }
    return [...names].map((name) => ({ name }))
  }

  /** 优先根作用域（全局注册表）；读不到时退回缓存。 */
  resolveLive() {
    const refreshed = this.refreshTools()
    if (refreshed) return { tools: refreshed.tools, source: 'root' }
    if (this.toolsCache.length > 0) return { tools: this.toolsCache, source: 'cache' }
    return { tools: [], source: 'none' }
  }

  /** 新会话的默认选择：面板里显式设过（setDefault）以 state 为准，否则用配置声明的默认。 */
  effectiveDefault() {
    if (this.configDefault && !this.state.state.defaultExplicit) return this.configDefault
    return this.state.state.default
  }

  /** 会话已有记录 → 用它；否则用新会话默认。 */
  resolveSelection(sessionId) {
    if (sessionId && this.state.state.sessions[sessionId]) return this.state.state.sessions[sessionId]
    return this.effectiveDefault()
  }

  selectionFor(agent) {
    return this.resolveSelection(sessionKey(agent))
  }

  /** 把 deny 遮罩装到 agent 上；重复调用先撤旧的，避免 restrictions 叠成死结。 */
  applyTo(agent) {
    const key = sessionKey(agent) ?? 'unknown'
    // 只用缓存/静态目录，不在这里读注册表（agent/created 会同步走到这里）。
    const sessionTools = this.knownTools()
    const selection = this.selectionFor(agent)
    const allow = new Set(this.config.alwaysAllow ?? [])
    const deny = deniedNames(sessionTools, selection, this.catalog).filter((tool) => !allow.has(tool))

    const previous = this.restrictions.get(key)
    if (previous?.dispose) {
      try {
        previous.dispose()
      } catch {
        // 已经释放过
      }
    }
    this.restrictions.delete(key)

    if (deny.length === 0) return { sessionId: key, denied: 0, hidden: 0 }

    try {
      const disposer = agent.ctx.tools.restrict({ deny })
      this.restrictions.set(key, disposer ?? null)
      return { sessionId: key, denied: deny.length, hidden: estimateHiddenTokens(sessionTools, selection, this.catalog, this.config) }
    } catch (error) {
      // 未知名字会抛：宁可不裁，也不让会话起不来。
      this.lastError = String(error?.message ?? error)
      this.logger('warn', 'restrict failed: ' + this.lastError)
      return { sessionId: key, denied: 0, hidden: 0, error: this.lastError }
    }
  }

  track(agent) {
    if (!agent) return
    const key = sessionKey(agent)
    if (!key) return
    this.agents.set(key, agent)
    this.applyTo(agent)
    // 缓存可能还没填（面板没开过）：延迟异步刷新，不在 agent/created 同步读注册表。
    this.scheduleRefresh()
  }

  /** 改选择：写盘 + 立刻对活动会话重新应用（允许中途切换）。 */
  setSelection(sessionId, selection) {
    const normalized = this.state.setSession(sessionId, normalizeSelection(selection))
    // RPC 路径：先刷新缓存，再按新选择应用。
    const refreshed = this.refreshTools()
    const agent = sessionId ? this.agents.get(sessionId) : null
    const applied = agent ? this.applyTo(agent) : null
    if (refreshed?.changed) {
      for (const other of this.agents.values()) {
        if (other !== agent) this.applyTo(other)
      }
    }
    this.state.prune()
    return { selection: normalized, applied }
  }

  setDefault(selection) {
    const normalized = this.state.setDefault(normalizeSelection(selection))
    return { selection: normalized }
  }

  reapplyAll() {
    for (const agent of this.agents.values()) this.applyTo(agent)
  }

  catalogView() {
    const resolved = this.resolveLive()
    const live = resolved.tools
    const grouped = groupTools(live, this.catalog)
    const totalTools = live.length
    const totalTokens = live.reduce((acc, tool) => acc + estimateTokens(JSON.stringify(tool)), 0)
    const bundles = this.catalog.bundles.map((bundle) => {
      const group = grouped.groups.find((item) => item.id === bundle.id)
      return {
        id: bundle.id,
        name: bundle.name,
        kind: bundle.kind,
        scanned: bundle.tools.length,
        live: group ? group.tools.length : 0,
        tokens: group ? group.tokens : 0,
      }
    })
    // 运行时才发现的外部组（MCP，或静态扫描漏掉的）
    for (const group of grouped.groups) {
      if (bundles.some((bundle) => bundle.id === group.id)) continue
      bundles.push({
        id: group.id,
        name: group.id,
        kind: group.id.startsWith('mcp:') ? 'mcp' : 'local',
        scanned: 0,
        live: group.tools.length,
        tokens: group.tokens,
      })
    }
    return {
      bundles: bundles.sort((a, b) => b.live - a.live || a.id.localeCompare(b.id)),
      builtin: grouped.builtin,
      builtinTokens: grouped.builtinTokens,
      totalTools,
      totalTokens,
      prefixCount: Object.keys(this.catalog.prefixes).length,
      scannedAt: this.scannedAt,
      state: { default: this.effectiveDefault(), sessions: Object.keys(this.state.state.sessions).length },
      error: this.lastError ?? this.lastToolError ?? this.state.error,
      toolError: this.lastToolError,
      toolsCachedAt: this.toolsCachedAt,
      version: packageVersion(),
    }
  }

  status() {
    const view = this.catalogView()
    const agent = this.agents.values().next().value
    const sessionId = agent ? sessionKey(agent) : null
    const selection = agent ? this.selectionFor(agent) : this.effectiveDefault()
    const resolved = this.resolveLive()
    const live = resolved.tools
    const deny = new Set(deniedNames(live, selection, this.catalog))
    const visibleTools = live.filter((tool) => !deny.has(tool.name)).length
    return {
      version: view.version,
      default: this.effectiveDefault(),
      selection,
      sessionId,
      sessions: Object.keys(this.state.state.sessions).length,
      bundles: view.bundles.length,
      liveTools: live.length,
      visibleTools,
      source: resolved.source,
      agents: this.agents.size,
      totalTokens: view.totalTokens,
      error: view.error,
    }
  }
}

function estimateHiddenTokens(liveTools, selection, catalog, config) {
  let tokens = 0
  const allow = new Set(config.alwaysAllow ?? [])
  for (const tool of liveTools) {
    if (allow.has(tool.name)) continue
    if (deniedNames([tool], selection, catalog).length === 0) continue
    tokens += estimateTokens(JSON.stringify(tool))
  }
  return tokens
}

let cachedVersion = null
function packageVersion() {
  if (cachedVersion) return cachedVersion
  try {
    cachedVersion = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version
  } catch {
    cachedVersion = '0.0.0'
  }
  return cachedVersion
}

export function apply(ctx, config = {}) {
  const runtime = new GateRuntime({ ctx, config })
  runtime.scan()

  try {
    ctx.on('agent/created', (payload) => runtime.track(payload?.agent))
    ctx.on('agent/disposed', (payload) => {
      const key = sessionKey(payload?.agent)
      if (!key) return
      runtime.agents.delete(key)
      const disposer = runtime.restrictions.get(key)
      if (disposer?.dispose) {
        try {
          disposer.dispose()
        } catch {
          // 已经没了
        }
      }
      runtime.restrictions.delete(key)
    })
  } catch (error) {
    runtime.logger('warn', 'cannot track agents: ' + (error?.message ?? error))
  }

  try {
    // MCP 是异步连上的：注册表一变就异步刷新缓存，再对活动 agent 补一刀。
    // 不在事件回调里同步读 getAll（避免重入注册表/触发 cordis inject 检查）。
    ctx.on('tools/change', () => runtime.scheduleRefresh(250))
  } catch (error) {
    runtime.logger('warn', 'cannot watch tools/change: ' + (error?.message ?? error))
  }

  try {
    for (const tool of createGateTools(runtime)) ctx.tools.register(tool)
  } catch (error) {
    runtime.logger('warn', 'cannot register tools: ' + (error?.message ?? error))
  }

  import('./lib/remote.mjs')
    .then(async (module) => {
      if (!module.GateRemoteService) throw new Error('GateRemoteService export missing')
      // await：fiber 激活失败（如旧协议访问 ctx.root）会在这里 reject，不再假成功。
      await ctx.plugin(module.GateRemoteService, { runtime })
      runtime.logger('info', 'RPC service registered (toolGate)')
    })
    .catch((error) => runtime.logger('warn', 'RPC service unavailable: ' + (error?.message ?? error)))

  return runtime
}

export { formatTokens, catalogSnapshot, normalizeSelection }
