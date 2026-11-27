// 类型安全的事件发射器。Events 是"事件名 → 载荷类型"的映射。

export type Unsubscribe = () => void;

export class Emitter<Events extends { [K in keyof Events]: unknown }> {
  private readonly handlers = new Map<keyof Events, Set<(payload: never) => void>>();

  /** 订阅事件，返回取消订阅函数。 */
  on<K extends keyof Events>(type: K, handler: (payload: Events[K]) => void): Unsubscribe {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    const h = handler as (payload: never) => void;
    set.add(h);
    return () => {
      set.delete(h);
    };
  }

  emit<K extends keyof Events>(type: K, payload: Events[K]): void {
    const set = this.handlers.get(type);
    if (!set || set.size === 0) return;
    // 复制一份再遍历：处理函数里取消订阅不会影响本次分发
    for (const h of [...set]) (h as (payload: Events[K]) => void)(payload);
  }

  /** 移除全部订阅（对象销毁时用）。 */
  clear(): void {
    this.handlers.clear();
  }

  listenerCount<K extends keyof Events>(type: K): number {
    return this.handlers.get(type)?.size ?? 0;
  }
}
