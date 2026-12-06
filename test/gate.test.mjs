import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import { attributeTool, deniedNames, groupTools, matchPrefix, scanPackageTools } from '../lib/catalog.mjs'
import { estimateTokens, formatTokens } from '../lib/tokens.mjs'
import { emptyState, normalizeSelection, normalizeState, StateFile } from '../lib/store.mjs'

const catalog = {
  bundles: [
    { id: 'dsh-kaipai', name: 'dsh-kaipai', kind: 'local', tools: ['kaipai_scene_add'] },
    { id: 'dsh-secret-vault', name: 'dsh-secret-vault', kind: 'local', tools: ['vault_status', 'vault_exec'] },
  ],
  prefixes: { kaipai_: 'mcp:kaipai', 'mcp__local-proxy__': 'mcp:local-proxy' },
}

test('attribute: mcp__ prefix wins over everything', () => {
  assert.equal(attributeTool('mcp__local-proxy__proxy_up', catalog), 'mcp:local-proxy')
  assert.equal(attributeTool('mcp__kaipai__render', catalog), 'mcp:kaipai')
})

test('attribute: configured prefix beats static scan', () => {
  assert.equal(attributeTool('kaipai_scene_add', catalog), 'mcp:kaipai')
})

test('attribute: static scan covers plain plugin tools', () => {
  assert.equal(attributeTool('vault_exec', catalog), 'dsh-secret-vault')
})

test('attribute: unknown names stay builtin (never hidden)', () => {
  assert.equal(attributeTool('read', catalog), null)
  assert.equal(attributeTool('pwsh', catalog), null)
})

test('matchPrefix picks the longest matching prefix', () => {
  const prefixes = { mcp__a__: 'A', mcp__ab__: 'B' }
  assert.equal(matchPrefix('mcp__ab__tool', prefixes), 'B')
  assert.equal(matchPrefix('nothing', prefixes), null)
})

test('deniedNames: all mode denies nothing', () => {
  const tools = [{ name: 'vault_exec' }, { name: 'read' }]
  assert.deepEqual(deniedNames(tools, { mode: 'all', bundles: [] }, catalog), [])
})

test('deniedNames: none mode denies every attributable external tool', () => {
  const tools = [{ name: 'vault_exec' }, { name: 'kaipai_render' }, { name: 'read' }, { name: 'pwsh' }]
  assert.deepEqual(deniedNames(tools, { mode: 'none', bundles: [] }, catalog), ['vault_exec', 'kaipai_render'])
})

test('deniedNames: custom keeps only the listed bundles', () => {
  const tools = [{ name: 'vault_exec' }, { name: 'kaipai_render' }]
  assert.deepEqual(deniedNames(tools, { mode: 'custom', bundles: ['mcp:kaipai'] }, catalog), ['vault_exec'])
})

test('deniedNames ignores tools that are not attributable', () => {
  const tools = [{ name: 'read' }, { name: 'grep' }]
  assert.deepEqual(deniedNames(tools, { mode: 'none', bundles: [] }, catalog), [])
})

test('groupTools separates builtin from bundles', () => {
  const tools = [
    { name: 'read', description: 'x'.repeat(100) },
    { name: 'vault_exec', description: 'y'.repeat(100) },
    { name: 'kaipai_render', description: 'z'.repeat(100) },
  ]
  const grouped = groupTools(tools, catalog)
  assert.equal(grouped.builtin, 1)
  assert.equal(grouped.groups.length, 2)
  assert.ok(grouped.builtinTokens > 0)
  assert.ok(grouped.groups.every((group) => group.tokens > 0))
})

test('tokens: CJK is denser than ASCII and formats compactly', () => {
  assert.ok(estimateTokens('中文中文中文') > estimateTokens('abcdefghij'))
  assert.equal(formatTokens(31600), '31.6k')
  assert.equal(formatTokens(12), '12')
})

test('selection: custom keeps bundles, other modes clear them', () => {
  assert.deepEqual(normalizeSelection({ mode: 'custom', bundles: ['b', 'a', 'a'] }), { mode: 'custom', bundles: ['a', 'b'] })
  assert.deepEqual(normalizeSelection({ mode: 'all', bundles: ['a'] }), { mode: 'all', bundles: [] })
  assert.deepEqual(normalizeSelection({ mode: 'none' }), { mode: 'none', bundles: [] })
  assert.deepEqual(normalizeSelection(null), { mode: 'all', bundles: [] })
})

test('selection: unknown mode falls back to the previous one', () => {
  assert.deepEqual(normalizeSelection({ mode: 'bogus' }, { mode: 'custom', bundles: ['x'] }), { mode: 'custom', bundles: ['x'] })
})

test('state: normalize drops garbage and clamps sessions', () => {
  const state = normalizeState({
    default: { mode: 'none' },
    sessions: { s1: { mode: 'custom', bundles: ['b'] }, '': { mode: 'all' }, s2: null },
  })
  assert.deepEqual(state.default, { mode: 'none', bundles: [] })
  assert.deepEqual(Object.keys(state.sessions), ['s1', 's2'])
  assert.deepEqual(state.sessions.s1, { mode: 'custom', bundles: ['b'] })
})

test('state file: session inherits default until it has its own row', () => {
  const dir = process.env.TEMP ?? '/tmp'
  const file = new StateFile(dir)
  file.state = normalizeState({ default: { mode: 'none' }, sessions: { s1: { mode: 'all' } } })
  assert.deepEqual(file.resolve('s1'), { mode: 'all', bundles: [] })
  assert.deepEqual(file.resolve('s2'), { mode: 'none', bundles: [] })
  assert.deepEqual(file.resolve(null), { mode: 'none', bundles: [] })
})

test('scanPackageTools reads defineTool names and ignores unrelated packages', () => {
  const names = scanPackageTools(fileURLToPath(new URL('../fixtures/scan-demo', import.meta.url)))
  assert.ok(names.includes('demo_alpha'), 'demo_alpha missing: ' + names.join(','))
  assert.ok(names.includes('demo_beta'), 'demo_beta missing: ' + names.join(','))
})

test('emptyState is a clean default', () => {
  assert.deepEqual(emptyState().default, { mode: 'all', bundles: [] })
})
