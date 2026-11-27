import type { JunctionGeometry, SegmentGeometry } from '../core/geometry/types';
import type { FromPlanWorker, ToPlanWorker } from '../core/network/interchangeJob';
import type { Crossing, InterchangeForm, InterchangeTier, TemplatePlan } from '../core/network/interchangeTemplate';
import type { RoadNetwork } from '../core/network/RoadNetwork';

// 立交规划的主线程端：把任务发给 Worker（interchangeJob.ts），收进度、还原预览几何。

export interface PlanPort {
  postMessage(message: ToPlanWorker): void;
  onmessage: ((event: { data: FromPlanWorker }) => void) | null;
  /** 真 Worker 有，测试里的内存通道没有。 */
  terminate?(): void;
}

/** 一次规划当前的进度。几何对象在没变时保持同一个引用（PreviewMeshes.sync 按对象复用网格）。 */
export interface PlanProgress {
  readonly done: number;
  readonly total: number;
  readonly segments: readonly SegmentGeometry[];
  readonly junctions: readonly JunctionGeometry[];
  /** 生成完时的结果，生成中为 null。 */
  readonly result: TemplatePlan | null;
}

export class InterchangeClient {
  private readonly port: PlanPort;
  private job = 0;
  /** Worker 里已建好的路网版本；变了才重新序列化发送。 */
  private sentVersion: number | null = null;
  private readonly segments = new Map<number, SegmentGeometry>();
  private readonly junctions = new Map<number, JunctionGeometry>();
  private current: PlanProgress | null = null;
  private failure: string | null = null;
  /** 有新进度时调用。 */
  onUpdate: (() => void) | null = null;

  constructor(port: PlanPort) {
    this.port = port;
    port.onmessage = (e) => this.receive(e.data);
  }

  /** 最新进度；还没有收到第一条消息时为 null。 */
  get progress(): PlanProgress | null {
    return this.current;
  }

  /** Worker 报告的错误（代码缺陷，不是规划失败）；没有时为 null。 */
  get error(): string | null {
    return this.failure;
  }

  /** 开始新的规划，旧的作废。路网版本（revision）没变时不重新发送路网。 */
  start(network: RoadNetwork, netVersion: number, crossing: Crossing, form: InterchangeForm, tier: InterchangeTier): void {
    this.job++;
    this.current = null;
    this.failure = null;
    this.segments.clear();
    this.junctions.clear();
    const msg: ToPlanWorker = { type: 'plan', job: this.job, netVersion, crossing, form, tier };
    if (this.sentVersion !== netVersion) {
      msg.network = network.toJSON();
      this.sentVersion = netVersion;
    }
    this.port.postMessage(msg);
  }

  /** 作废当前规划。 */
  cancel(): void {
    this.job++;
    this.current = null;
    this.port.postMessage({ type: 'cancel' });
  }

  dispose(): void {
    this.job++;
    this.port.onmessage = null;
    this.port.terminate?.();
  }

  private receive(m: FromPlanWorker): void {
    if (m.job !== this.job) return;
    if (m.type === 'error') {
      this.failure = m.message;
      this.onUpdate?.();
      return;
    }
    for (const s of m.segments) this.segments.set(s.segmentId, s);
    for (const j of m.junctions) this.junctions.set(j.nodeId, j);
    this.current = {
      done: m.done,
      total: m.total,
      segments: m.segmentIds.map((id) => this.segments.get(id)!),
      junctions: m.junctionIds.map((id) => this.junctions.get(id)!),
      result: m.result,
    };
    this.onUpdate?.();
  }
}
