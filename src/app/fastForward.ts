import { MAX_STEPS_PER_REQUEST, type SimSpeed } from '../sim/SimClient';
import { STEP_SECONDS } from '../sim/engine/config';

// 快进：每帧给 Worker 发一次最大步数的推进请求，不按真实时间限速。试玩和调试用，只用 SimClient 现有的接口。

/** FastForward 用到的 SimClient 部分。 */
export interface FastForwardClient {
  setSpeed(speed: SimSpeed): void;
  tick(realDt: number): void;
  /** 已发出的推进请求数。 */
  readonly requests: number;
  latest(): { readonly time: number } | null;
}

/** 一次请求最多推进的模拟时间（秒）。 */
const CHUNK_SECONDS = MAX_STEPS_PER_REQUEST * STEP_SECONDS;

export class FastForward {
  private readonly target: number;
  /** 已经请求推进到的模拟时间。 */
  private requestedUntil: number;
  /** 上一块时间已交给客户端，但上一次推进还没回来，请求没发出。 */
  private waiting = false;

  constructor(
    private readonly client: FastForwardClient,
    seconds: number,
  ) {
    const start = client.latest()?.time ?? 0;
    this.target = start + seconds;
    this.requestedUntil = start;
    // 暂停时 tick 也要发请求；客户端的倍速只用来换算真实时间，这里按 1 传模拟秒数
    client.setSpeed(1);
  }

  /** 每帧调用一次，替代这一帧的 client.tick；返回 true 表示已推进到目标时间。 */
  step(): boolean {
    const time = this.client.latest()?.time ?? 0;
    // 模拟只推进整步，不足一步的零头留在 Worker 里
    if (time >= this.target - STEP_SECONDS + 1e-9) return true;
    const before = this.client.requests;
    if (this.waiting) {
      this.client.tick(0);
    } else {
      const chunk = Math.min(CHUNK_SECONDS, this.target - this.requestedUntil);
      if (chunk <= 0) return false;
      this.requestedUntil += chunk;
      this.client.tick(chunk);
      this.waiting = true;
    }
    if (this.client.requests > before) this.waiting = false;
    return false;
  }
}
