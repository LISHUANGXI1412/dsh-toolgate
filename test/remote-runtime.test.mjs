/**
 * DSH 0.3.0-rc.1（cordis 4.2.0）兼容性回归。
 *
 * 旧依赖 dsh-typert-protocol 0.2.1-rc.2 的 bindTypertRemote 访问 `ctx.root`，
 * 新版 cordis 移除了该属性并抛 `cannot get property "root" without inject`，
 * 导致 GateRemoteService 构造失败、设置页/输入框下拉的 toolGate RPC 静默失效。
 * 这里用安装后的真实 cordis 4.2.0 起 Context，断言服务能注册、绑定 5 个方法。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { GateRemoteService } from '../lib/remote.mjs'

const EXPECTED_METHODS = ['getCatalog', 'getSession', 'setDefault', 'setSelection', 'status']

function fakeRuntime() {
  const selection = { mode: 'all', bundles: [] }
  return {
    state: { state: { default: selection, sessions: {} }, resolve: () => selection },
    resolveSelection: () => selection,
    restrictions: new Map(),
    catalogView: () => ({ bundles: [], totalTools: 0, version: '0.1.0' }),
    status: () => ({ version: '0.1.0', liveTools: 0, visibleTools: 0 }),
    setSelection: () => ({ selection, applied: null }),
    setDefault: () => ({ selection }),
  }
}

test('运行期依赖：typert-protocol 0.3 + cordis 4.2', () => {
  const read = (pkg) => JSON.parse(readFileSync(new URL(`../node_modules/${pkg}/package.json`, import.meta.url), 'utf8')).version
  assert.equal(read('@deepseek-ai/dsh-typert-protocol'), '0.3.0-rc.1')
  assert.match(read('@deepseek-ai/cordis'), /^4\.2\./)
})

test('GateRemoteService 在 cordis 4.2.0 上激活成功并绑定 toolGate', async () => {
  const ctx = new Context()
  const runtime = fakeRuntime()
  await ctx.plugin(GateRemoteService, { runtime })

  const service = ctx.get('toolGate')
  assert.ok(service, 'ctx.get("toolGate") 必须拿到已注册的服务')
  assert.equal(service.typertRemote.namespace, 'toolGate')
  assert.deepEqual(service.getCatalog(), { bundles: [], totalTools: 0, version: '0.1.0' })
  assert.deepEqual(
    remoteMethods(service).map((marker) => marker.exportName ?? marker.method).sort(),
    EXPECTED_METHODS,
  )
})
