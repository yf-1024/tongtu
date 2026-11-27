import type { JunctionGeometry, SegmentGeometry } from '../geometry/types';
import { FLAT_GROUND } from '../ground';
import { networkBase } from './planBase';
import { RoadNetwork, type NetworkJSON } from './RoadNetwork';
import { plannedPreviewGeometry } from './rampSite';
import { type Crossing, type InterchangeForm, type InterchangeTier, type TemplatePlan, TemplateRun } from './interchangeTemplate';

// 立交逐步规划的 Worker 端处理器：在 Worker 里建 TemplateRun、每步发回预览几何，主线程只收结果。
// 不依赖 Worker 的全局对象，测试里可以直接调用。路网用存档 JSON 传入，Worker 里地面固定为平地。

export type ToPlanWorker =
  | {
      type: 'plan';
      /** 任务号，发回的消息都带着它，主线程据此丢弃过期消息。 */
      job: number;
      /** 路网版本；与上一次相同时不带 network，沿用 Worker 里已建好的路网。 */
      netVersion: number;
      network?: NetworkJSON;
      crossing: Crossing;
      form: InterchangeForm;
      tier: InterchangeTier;
    }
  | { type: 'cancel' };

export type FromPlanWorker =
  | {
      type: 'progress';
      job: number;
      done: number;
      total: number;
      /** 当前预览包含的全部路段、路口（id 列表，顺序与 plannedPreviewGeometry 返回的一致）。 */
      segmentIds: number[];
      junctionIds: number[];
      /** 其中上一条消息之后新出现的几何对象（几何对象没变的不重发）。 */
      segments: SegmentGeometry[];
      junctions: JunctionGeometry[];
      /** 生成完（成功或失败）时带结果。 */
      result: TemplatePlan | null;
    }
  | { type: 'error'; job: number; message: string };

export type PlanPost = (message: FromPlanWorker) => void;

/** 让出事件循环，使排在队列里的新消息先被处理。 */
export type Yield = () => Promise<void>;

export function createPlanHost(post: PlanPost, yieldNow: Yield): (message: ToPlanWorker) => void {
  let net: RoadNetwork | null = null;
  let netVersion = -1;
  /** 当前任务号；收到新的 plan 或 cancel 就变，跑着的旧任务发现后退出。 */
  let current = 0;
  let nextToken = 0;

  async function run(msg: Extract<ToPlanWorker, { type: 'plan' }>, token: number): Promise<void> {
    try {
      if (msg.network) {
        net = RoadNetwork.fromJSON(msg.network, FLAT_GROUND);
        netVersion = msg.netVersion;
      } else if (net === null || netVersion !== msg.netVersion) {
        throw new Error('路网版本不一致');
      }
      const base = networkBase(net);
      const run = new TemplateRun(base, msg.crossing, msg.form, msg.tier);
      // 已经发过的几何对象；plannedPreviewGeometry 对没变的路段、路口返回同一个对象
      const sent = new WeakSet<object>();
      const report = (): void => {
        const cs = run.changeset;
        const g = cs ? plannedPreviewGeometry(run.view, cs) : { segments: [], junctions: [] };
        const fresh = <T extends object>(list: readonly T[]): T[] => list.filter((x) => !sent.has(x));
        const segments = fresh(g.segments);
        const junctions = fresh(g.junctions);
        for (const x of [...segments, ...junctions]) sent.add(x);
        post({
          type: 'progress',
          job: msg.job,
          done: run.done,
          total: run.total,
          segmentIds: g.segments.map((s) => s.segmentId),
          junctionIds: g.junctions.map((j) => j.nodeId),
          segments,
          junctions,
          result: run.finished ? run.result() : null,
        });
      };
      report();
      while (!run.finished) {
        await yieldNow();
        if (current !== token) return;
        run.step();
        report();
      }
    } catch (e) {
      post({ type: 'error', job: msg.job, message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (msg) => {
    current = ++nextToken;
    if (msg.type === 'plan') void run(msg, current);
  };
}
