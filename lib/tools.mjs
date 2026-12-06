/**
 * Host 工具：一个只读摘要（免费）。
 * 说明写短：它自己也是 schema 成本的一部分。
 * 注意：不 import @deepseek-ai/dsh-tools —— 插件按目录安装时解析不到那层
 * node_modules；注册表接受这种普通对象形状。
 */
import { formatTokens } from './tokens.mjs'

const TEXT_OUTPUT = Object.freeze({
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: String(value) }],
})

export function createGateTools(runtime) {
  return [
    {
      name: 'tool_gate_status',
      description:
        "Show this session's tool-gate selection and the token cost of each external tool bundle (local plugins + MCP servers).",
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: TEXT_OUTPUT,
      timeoutMs: 5000,
      isConcurrencySafe: () => true,
      async execute() {
        const view = runtime.catalogView()
        const status = runtime.status()
        const lines = [
          `tool-gate v${status.version} · 默认 ${status.default.mode} · 本会话 ${status.selection.mode}${
            status.selection.mode === 'custom' ? ' [' + status.selection.bundles.join(', ') + ']' : ''
          }`,
          `工具 ${status.visibleTools}/${view.totalTools} 可见 · 外部约 ${formatTokens(view.totalTokens)} tokens/请求 · 内置 ${view.builtin} 个不受影响`,
        ]
        for (const bundle of view.bundles) {
          const chosen =
            status.selection.mode === 'all' || (status.selection.mode === 'custom' && status.selection.bundles.includes(bundle.id))
          lines.push(`  ${chosen ? '✓' : '✗'} ${bundle.id} — ${bundle.live} 个 / ${formatTokens(bundle.tokens)} tokens`)
        }
        if (view.error) lines.push('注意: ' + view.error)
        return lines.join('\n')
      },
    },
  ]
}
