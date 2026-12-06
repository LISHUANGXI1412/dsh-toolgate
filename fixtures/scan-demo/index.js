// 扫描用的小样例：只有 defineTool/register 附近的 name 才算工具。
export const alpha = defineTool({
  name: 'demo_alpha',
  description: 'first demo tool',
  parameters: {},
})

export const beta = defineTool({
  name: 'demo_beta',
  description: 'second demo tool',
  parameters: {},
})

export const unrelated = { name: 'not_a_tool' }
