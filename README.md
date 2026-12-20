# @lishuangxi/dsh-toolgate

**每个会话自己决定：注入哪些「外部插件」的工具。**

DSH 每次请求都会把**全部**工具的 schema 发一遍。实测本机：127 个工具 / 103 KB / ≈31.6k tokens，其中开拍的 51 个工具占 41%；而这些工具在写代码的会话里一次都不会用。

这个插件在对话输入框左侧放一个紧凑的下拉：选好这一轮要哪些插件，Host 在会话创建时用 `ctx.tools.restrict({ deny })` 把没选的工具从模型可见集里裁掉——**schema 根本不发**。DSH 自带工具完全不动。

## 只对外部插件生效

- ✅ 本地安装的插件（`dsh-secret-vault`、`dsh-memory-local`、`dsh-skill-kit`…）
- ✅ MCP 服务（开拍 `kaipai_*`、`mcp__local-proxy__*`…）
- ❌ DSH 自带工具（`read` / `write` / `pwsh` / `glob`…）永不裁剪
- ❌ 归属不明的工具也永不裁剪——宁可不省，不可误关

## 用法

1. 输入框左侧点「工具 127/127」。
2. 选「全部外部 / 无外部（仅内置）/ 自定义勾选」。
3. 点「应用」。

- **新会话**：没有活动会话时，选择写进「新会话默认」。
- **中途切换**：允许，但会**让本会话的 prompt 缓存从变化的第一个 schema token 起失效一次**（面板会提示）。这是缓存机制决定的，不是插件偷懒。
- 默认值：`all`（全部外部），装上不改变任何现有行为；可用配置 `defaultMode` / `defaultBundles` 指定新会话的默认选择。

## 成本

面板与 `tool_gate_status` 都显示每个 bundle 的工具数与估算 tokens：

```
工具 76/127 可见 · 外部约 26.3k tokens/请求 · 内置 68 个不受影响
  ✓ mcp:kaipai — 51 个 / 13.0k tokens
  ✓ mcp:local-proxy — 8 个 / 0.6k tokens
```

token 数是 CJK 感知的估算（1.6 字符/token 中文、3.6 英文），实测误差约 7%，用来判断量级，不是账单。

## 归属怎么判断

1. `mcp__<server>__<tool>` → `mcp:<server>`
2. `cordis.patch.yml` 里的 `prefixes`（默认登记了 `kaipai_` / `mcp__kaipai__`）
3. 静态扫描外部包源码里的 `defineTool({ name })` / `tools.register({ name })`
4. 都不命中 → 视为内置，永不隐藏

新装了插件没被识别？在 `cordis.patch.yml` 的 `prefixes` 里补一条即可。

## 配置

```yaml
- insert:
    - id: tool-gate
      name: '@lishuangxi/dsh-toolgate'
      config:
        defaultMode: all        # all | none | custom — 新会话默认；面板里显式设过（setDefault）则面板优先
        defaultBundles: []      # custom 模式下默认保留的 bundle id
        prefixes: { kaipai_: mcp:kaipai }
        alwaysAllow: [tool_gate_status, tool_gate_apply]
```

状态文件：`<DSH_HOME>/tool-gate/state.json`（全局默认 + 每会话选择，保留最近 200 个会话）。在面板里把选择设为「新会话默认」会写入 `defaultExplicit: true`，此后以 state.json 为准；否则用配置里的 `defaultMode` / `defaultBundles`。

## 开发

```bash
npm test
```

结构：`index.js`（agent 挂钩 + restrict 应用）、`lib/catalog.mjs`（扫描与归属）、`lib/store.mjs`（选择状态）、`lib/tokens.mjs`（估算）、`lib/remote.mjs`（RPC）、`lib/tools.mjs`（`tool_gate_status`）、`client/panel.js`（输入框左侧下拉）。

## 兼容性

需要 DSH `0.3.0-rc.1`（cordis 4.2.0），依赖 `@deepseek-ai/dsh-typert-protocol` `0.3.0-rc.1`（旧版 0.2.x 访问 `ctx.root` 在新 cordis 上会让 RPC 服务注册失败）。

工具表通过新版 `ctx.tools.getAll(scope?)` 读取（旧 `view()` 保留为回退）。读取只发生在 RPC（`catalogView` / `status`）、`tool_gate_status` 执行时或延迟定时器里，结果写入缓存；`agent/created` → `applyTo` 只用缓存/静态目录计算 deny，不在 agent 生命周期回调里同步查询注册表，读不到时不裁剪、不影响会话恢复。

MIT。
