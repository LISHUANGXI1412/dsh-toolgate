/**
 * 外部来源目录：谁知道哪些工具属于哪个插件。
 *
 * DSH 自带的工具永远不动（用户明确要求只管理外来安装的）。
 * 归属判断顺序：
 *   1. `mcp__<server>__<tool>` → `mcp:<server>`
 *   2. 配置里的前缀表（MCP 工具名不一定带 mcp__ 前缀，例如 kaipai_*）
 *   3. 静态扫描：外部插件的源码里 defineTool({ name }) / tools.register({ name })
 *   4. 都不命中 → 视为内置，永不隐藏
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { estimateTokens } from './tokens.mjs'

const SKIP_PACKAGES = new Set(['.bin', '.modules.yaml', '.pnpm', '@lishuangxi/dsh-toolgate', 'dsh-toolgate', 'dsh-tool-gate'])
const TOOL_NAME = /(?:defineTool\s*\(\s*\{|tools\.register\s*\(\s*\{|register\s*\(\s*defineTool\s*\(\s*\{)[\s\S]{0,600}?\bname\s*:\s*['"]([a-zA-Z][\w.-]*)['"]/g
/** 文件里出现注册调用后，把所有形如 snake_case 的 name 字面量都当成候选工具名。 */
const NAME_LITERAL = /\bname\s*:\s*['"]([a-z][a-z0-9]*(?:_[a-z0-9]+)+)['"]/g
const REGISTERS = /defineTool|tools\.register|registerTools|ctx\.tools/

/** 从包目录里扫出它注册的工具名：先确认这个包会注册工具，再收全包的 name 字面量。 */
export function scanPackageTools(dir) {
  const files = []
  const walk = (current, depth) => {
    if (depth > 3) return
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.') || entry.name === 'test' || entry.name === 'tests') continue
        walk(full, depth + 1)
        continue
      }
      if (/\.(mjs|cjs|js)$/.test(entry.name)) files.push(full)
    }
  }
  walk(dir, 0)

  const sources = []
  for (const file of files) {
    try {
      if (statSync(file).size > 2 * 1024 * 1024) continue
      sources.push(readFileSync(file, 'utf8'))
    } catch {
      // 读不到就跳过
    }
  }
  // 不注册工具的包（纯 UI 插件）不配拥有名字映射，避免误伤。
  if (!sources.some((source) => REGISTERS.test(source))) return []

  const names = new Set()
  for (const source of sources) {
    TOOL_NAME.lastIndex = 0
    let match
    while ((match = TOOL_NAME.exec(source)) !== null) names.add(match[1])
    NAME_LITERAL.lastIndex = 0
    while ((match = NAME_LITERAL.exec(source)) !== null) names.add(match[1])
  }
  return [...names].sort()
}

/**
 * 扫 profile 的 node_modules，列出所有外部包（`@deepseek-ai/*` 是自带，跳过）。
 * @returns {{id:string,name:string,tools:string[],kind:'local'}[]}
 */
export function scanBundles(nodeModulesDir) {
  const out = []
  let entries
  try {
    entries = readdirSync(nodeModulesDir, { withFileTypes: true })
  } catch {
    return out
  }
  // pnpm 把包装成符号链接：Dirent.isDirectory() 为 false，必须跟随链接。
  const isDirEntry = (full, entry) => {
    if (entry.isDirectory()) return true
    if (!entry.isSymbolicLink()) return false
    try {
      return statSync(full).isDirectory()
    } catch {
      return false
    }
  }
  for (const entry of entries) {
    if (SKIP_PACKAGES.has(entry.name)) continue
    const full = join(nodeModulesDir, entry.name)
    if (!isDirEntry(full, entry)) continue
    if (entry.name.startsWith('@')) {
      let scoped = []
      try {
        scoped = readdirSync(full, { withFileTypes: true })
      } catch {
        continue
      }
      for (const child of scoped) {
        if (!child.isDirectory() && !child.isSymbolicLink()) continue
        const id = `${entry.name}/${child.name}`
        if (id.startsWith('@deepseek-ai/')) continue
        const dir = join(full, child.name)
        const tools = scanPackageTools(dir)
        if (tools.length === 0) continue
        out.push({ id, name: readPackageName(dir) ?? id, tools, kind: 'local' })
      }
      continue
    }
    const tools = scanPackageTools(full)
    if (tools.length === 0) continue
    out.push({ id: entry.name, name: readPackageName(full) ?? entry.name, tools, kind: 'local' })
  }
  return out
}

function readPackageName(dir) {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return typeof pkg.name === 'string' ? pkg.name : null
  } catch {
    return null
  }
}

/** 前缀表里最长的那个匹配（避免 `mcp__a__` 抢走 `mcp__ab__`）。 */
export function matchPrefix(name, prefixes) {
  let best = null
  for (const prefix of Object.keys(prefixes ?? {})) {
    if (name.startsWith(prefix) && (best === null || prefix.length > best.length)) best = prefix
  }
  return best === null ? null : prefixes[best]
}

/**
 * 单个工具归到哪个 bundle；null = 内置 / 无法归属（永不隐藏）。
 * @param {string} name
 * @param {{bundles:{id:string,tools:string[]}[], prefixes:Record<string,string>}} catalog
 */
export function attributeTool(name, catalog) {
  const mcp = /^mcp__([^_].*?)__/.exec(name)
  if (mcp) return 'mcp:' + mcp[1]
  const byPrefix = matchPrefix(name, catalog.prefixes)
  if (byPrefix) return byPrefix
  for (const bundle of catalog.bundles ?? []) {
    if (bundle.tools.includes(name)) return bundle.id
  }
  return null
}

/**
 * 把 live 工具按 bundle 分组并估算成本。
 * @param {{name:string,description?:string,parameters?:object}[]} tools
 */
export function groupTools(tools, catalog) {
  const groups = new Map()
  let builtin = 0
  let builtinTokens = 0
  for (const tool of tools) {
    const json = JSON.stringify(tool)
    const tokens = estimateTokens(json)
    const id = attributeTool(tool.name, catalog)
    if (id === null) {
      builtin += 1
      builtinTokens += tokens
      continue
    }
    const entry = groups.get(id) ?? { id, tools: [], chars: 0, tokens: 0 }
    entry.tools.push(tool.name)
    entry.chars += json.length
    entry.tokens += tokens
    groups.set(id, entry)
  }
  return { groups: [...groups.values()], builtin, builtinTokens }
}

/** 选中的 bundle 之外的工具名 → 要 deny 的清单（只取 live 里存在的名字）。 */
export function deniedNames(liveTools, selection, catalog) {
  if (!selection || selection.mode === 'all') return []
  const allowed = new Set(Array.isArray(selection.bundles) ? selection.bundles : [])
  const deny = []
  for (const tool of liveTools) {
    const owner = attributeTool(tool.name, catalog)
    if (owner === null) continue
    if (selection.mode === 'none' || !allowed.has(owner)) deny.push(tool.name)
  }
  return deny
}

/** 干净、可序列化的目录快照，给客户端用。 */
export function catalogSnapshot(bundles, prefixes) {
  return {
    bundles: bundles.map((bundle) => ({ id: bundle.id, name: bundle.name, kind: bundle.kind, tools: bundle.tools.length })),
    prefixes: { ...prefixes },
  }
}
