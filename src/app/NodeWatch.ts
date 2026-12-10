import type { NodeId } from '../core/network/types';

/**
 * 选中路口期间按间隔异步查询路口信息并推送：选中的路口变了先推 null 并重置计时，
 * 查询结果回来时选中的已经换了就丢弃。子类只给出间隔和查询方法。
 */
export abstract class NodeWatch<T> {
  private node: NodeId | null = null;
  private timer = 0;
  /** 每次换选中的路口加 1；查询结果回来时选中的已经换了就丢弃。 */
  private serial = 0;

  constructor(
    /** 选中期间每隔这么久（真实时间，秒）查询一次。 */
    private readonly interval: number,
    /** 结果变化时调用：查询结果回来、换选中的路口时。 */
    private readonly push: (value: T | null) => void,
  ) {}

  /** 查询 node，结果通过 done 交回（可能异步）。 */
  protected abstract query(node: NodeId, done: (value: T | null) => void): void;

  /** 每帧调用：node 是当前选中的路口，realDt 是真实时间（秒）。 */
  frame(node: NodeId | null, realDt: number): void {
    if (node !== this.node) {
      this.node = node;
      this.serial++;
      this.timer = 0;
      this.push(null);
    }
    if (node === null) return;
    this.timer -= realDt;
    if (this.timer > 0) return;
    this.timer = this.interval;
    const serial = this.serial;
    this.query(node, (value) => {
      if (serial === this.serial) this.push(value);
    });
  }
}
