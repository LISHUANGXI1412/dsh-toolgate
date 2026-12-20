/**
 * GateRuntime 与新版 tools 服务（getAll，无 view）的兼容性回归。
 *
 * 重点验证：
 *  - 读工具表走 `getAll(scope?)`，旧 `view()` 保留为回退；
 *  - getAll 抛错（无 root / 注册表冲突）时只降级、不外抛；
 *  - agent/created → track → applyTo 这条同步路径 **不会** 调 getAll，
 *    也不依赖 agent.ctx，只消费缓存/静态目录。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'dsh-tool-gate-runtime-'))
process.env.DSH_HOME = home
const { GateRuntime } = await import('../index.js')

const catalog = {
  bundles: [
    { id: 'dsh-secret-vault', name: 'dsh-secret-vault', kind: 'local', tools: ['vault_exec', 'vault_status'] },
  ],
  prefixes: { kaipai_: 'mcp:kaipai' },
}

const live = [
  { name: 'read', description: 'builtin' },
  { name: 'vault_exec', description: 'external' },
  { name: 'kaipai_render', description: 'mcp' },
]

function makeRuntime(tools, { config = {} } = {}) {
  const warnings = []
  const ctx = { tools, logger: { warn: (m) => warnings.push(m), info() {} } }
  const runtime = new GateRuntime({ ctx, config })
  runtime.catalog = structuredClone(catalog)
  return { runtime, ctx, warnings }
}

test.after(async () => {
  await rm(home, { recursive: true, force: true })
})

test('catalogView 通过新版 getAll() 读取全局工具表', () => {
  const calls = []
  const { runtime } = makeRuntime({
    getAll(scope) {
      calls.push(scope)
      return live
    },
  })
  const view = runtime.catalogView()
  assert.equal(calls.length, 1)
  assert.equal(calls[0], undefined, '未指定 scope 时应读 unscoped 全局视图')
  assert.equal(view.totalTools, 3)
  assert.equal(view.builtin, 1)
  const vault = view.bundles.find((b) => b.id === 'dsh-secret-vault')
  assert.equal(vault.live, 1)
  const kaipai = view.bundles.find((b) => b.id === 'mcp:kaipai')
  assert.equal(kaipai.live, 1)
  assert.equal(view.error, null)
})

test('旧版 view() 入口仍可作为兼容回退', () => {
  const { runtime } = makeRuntime({
    view() {
      return { visible: new Map([['vault_exec', { name: 'vault_exec', description: 'old api' }]]) }
    },
  })
  const view = runtime.catalogView()
  assert.equal(view.totalTools, 1)
  assert.equal(view.bundles.find((b) => b.id === 'dsh-secret-vault').live, 1)
})

test('getAll 抛 ToolRegistryUnavailableError 时降级为 0 工具且不外抛', () => {
  const { runtime, warnings } = makeRuntime({
    getAll() {
      const error = new Error('The selected tool registry is unavailable.')
      error.name = 'ToolRegistryUnavailableError'
      throw error
    },
  })
  const view = runtime.catalogView()
  assert.equal(view.totalTools, 0)
  assert.match(view.error, /registry is unavailable/)
  assert.equal(runtime.status().liveTools, 0)
  assert.ok(warnings.some((line) => line.includes('tools.getAll failed')))
})

test('缓存保留：一次读取成功后再失败，仍沿用上次结果', () => {
  let fail = false
  const { runtime } = makeRuntime({
    getAll() {
      if (fail) throw new Error('tool registry inclusion cycle')
      return live
    },
  })
  assert.equal(runtime.catalogView().totalTools, 3)
  fail = true
  const view = runtime.catalogView()
  assert.equal(view.totalTools, 3, '失败时退回缓存')
  assert.match(view.toolError, /inclusion cycle/)
})

test('agent/created 路径（track → applyTo）不调 getAll，也不访问 agent.ctx 当无需裁剪', () => {
  let getAllCalls = 0
  const { runtime } = makeRuntime({
    getAll() {
      getAllCalls += 1
      return live
    },
  })
  runtime.catalogView()
  const before = getAllCalls
  // 默认 all：无需裁剪，applyTo 不应触碰 agent.ctx
  const agent = {
    session: { id: 's-all' },
    get ctx() {
      throw new Error('cannot get property "agent" without inject')
    },
  }
  assert.doesNotThrow(() => runtime.track(agent))
  assert.equal(getAllCalls, before, 'track 内同步路径不得调用 getAll')
})

test('applyTo 用缓存/静态目录计算 deny 并调用 restrict，不读注册表', () => {
  let getAllCalls = 0
  const { runtime } = makeRuntime({
    getAll() {
      getAllCalls += 1
      return live
    },
  })
  runtime.state.state.default = { mode: 'none', bundles: [] }
  const applied = []
  const agent = {
    session: { id: 's-none' },
    ctx: {
      tools: {
        restrict(filter) {
          applied.push(filter.deny)
          return { dispose() {} }
        },
      },
    },
  }
  runtime.track(agent)
  assert.equal(getAllCalls, 0, 'track 同步路径不得调用 getAll')
  assert.equal(applied.length, 1)
  // 缓存为空 → 退回静态扫描目录：找到 vault_exec，但 kaipai_* 需要实时表
  assert.deepEqual([...applied[0]].sort(), ['vault_exec', 'vault_status'])
  // 静态目录之外的名字（如 MCP）不会在缓存为空时被误列
  assert.ok(!applied[0].includes('read'))
})

test('scheduleRefresh 延迟异步刷新缓存，并在工具表变化后重放 deny', async () => {
  let getAllCalls = 0
  const { runtime } = makeRuntime({
    getAll() {
      getAllCalls += 1
      return live
    },
  })
  runtime.state.state.default = { mode: 'none', bundles: [] }
  const denySets = []
  const agent = {
    session: { id: 's-async' },
    ctx: {
      tools: {
        restrict(filter) {
          denySets.push(filter.deny)
          return { dispose() {} }
        },
      },
    },
  }
  runtime.track(agent)
  assert.equal(getAllCalls, 0, 'track 里只应安排异步刷新')
  assert.equal(denySets[0].includes('kaipai_render'), false)
  // track 已经安排了一个延迟刷新（默认 50ms）；等它落地。
  await new Promise((resolve) => setTimeout(resolve, 90))
  assert.equal(getAllCalls, 1)
  assert.equal(runtime.toolsCache.length, 3)
  assert.equal(denySets.length, 2, '缓存变化后应重放 deny')
  assert.ok(denySets[1].includes('kaipai_render'))
  assert.ok(denySets[1].includes('vault_exec'))
  assert.ok(!denySets[1].includes('read'))
})

test('setSelection（RPC 路径）读取最新工具表并应用', () => {
  let getAllCalls = 0
  const { runtime } = makeRuntime({
    getAll() {
      getAllCalls += 1
      return live
    },
  })
  const denySets = []
  const agent = {
    session: { id: 's-sel' },
    ctx: {
      tools: {
        restrict(filter) {
          denySets.push(filter.deny)
          return { dispose() {} }
        },
      },
    },
  }
  runtime.track(agent) // 默认 all，无 restrict
  const result = runtime.setSelection('s-sel', { mode: 'custom', bundles: ['dsh-secret-vault'] })
  assert.equal(result.selection.mode, 'custom')
  assert.ok(getAllCalls >= 1)
  assert.equal(denySets.length, 1)
  assert.deepEqual(denySets[0], ['kaipai_render'])
})

test('配置的 defaultMode/defaultBundles 作为新会话默认；面板显式 setDefault 后以面板为准', () => {
  const { runtime } = makeRuntime(
    { getAll: () => live },
    { config: { defaultMode: 'custom', defaultBundles: ['dsh-secret-vault'] } },
  )
  const fresh = { session: { id: 's-config-default' } }
  assert.deepEqual(runtime.selectionFor(fresh), { mode: 'custom', bundles: ['dsh-secret-vault'] })
  assert.deepEqual(runtime.catalogView().state.default, { mode: 'custom', bundles: ['dsh-secret-vault'] })
  assert.equal(runtime.status().default.mode, 'custom')
  runtime.setDefault({ mode: 'none' })
  assert.deepEqual(runtime.selectionFor(fresh), { mode: 'none', bundles: [] })
  assert.deepEqual(runtime.catalogView().state.default, { mode: 'none', bundles: [] })
})
