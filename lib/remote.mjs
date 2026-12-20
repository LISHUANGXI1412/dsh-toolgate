/**
 * 客户端 ↔ Host 的 RPC。
 * ⚠ 网关对无编译元数据的服务走 SRC 回退：线上字段名 = 形参名，多余字段会被拒。
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

export function markRemoteMethod(serviceClass, method, exportName = method) {
  const instance = Object.create(serviceClass.prototype)
  const decorate = Remote(exportName)
  decorate(undefined, {
    kind: 'method',
    name: method,
    static: false,
    private: false,
    addInitializer(fn) {
      fn.call(instance)
    },
  })
}

export class GateRemoteService extends TypertRemoteService {
  static inject = []

  constructor(ctx, config = {}) {
    super(ctx, 'toolGate')
    this.runtime = config.runtime
  }

  /** 目录 + 分组成本 + 全局默认。 */
  getCatalog() {
    return this.runtime.catalogView()
  }

  /** 某个会话当前的选择。 */
  getSession(sessionId) {
    const selection = this.runtime.resolveSelection(sessionId)
    return { sessionId: sessionId ?? null, selection, applied: sessionId ? this.runtime.restrictions.has(sessionId) : false }
  }

  /** 改本会话的选择并立即生效（中途切换=一次缓存重置，用户已知情）。 */
  setSelection(sessionId, selection) {
    return this.runtime.setSelection(sessionId, selection)
  }

  /** 改新会话的默认值。 */
  setDefault(selection) {
    return this.runtime.setDefault(selection)
  }

  /** 只读摘要（设置页/调试用）。 */
  status() {
    return this.runtime.status()
  }
}

for (const method of ['getCatalog', 'getSession', 'setSelection', 'setDefault', 'status']) {
  markRemoteMethod(GateRemoteService, method)
}
