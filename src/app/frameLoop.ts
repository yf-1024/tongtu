const MAX_DT = 0.1;
/** 帧数据推给 UI 的间隔（秒）：每秒约 10 次，避免每帧触发 React 渲染。 */
const UI_PUSH_INTERVAL = 0.1;
/** FPS 每 0.5 s 统计一次，数字才不会跳得看不清。 */
const FPS_INTERVAL = 0.5;

/** requestAnimationFrame 循环：每帧给出截断后的 dt 和实际经过的 rawDt（秒）。 */
export class FrameLoop {
  private rafId = 0;
  private lastTime = -1;

  constructor(private readonly onFrame: (dt: number, rawDt: number) => void) {}

  start(): void {
    if (this.rafId !== 0) return;
    const loop = (timeMs: number): void => {
      this.rafId = requestAnimationFrame(loop);
      this.frame(timeMs / 1000);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.lastTime = -1;
  }

  private frame(now: number): void {
    const rawDt = this.lastTime < 0 ? 0 : now - this.lastTime;
    this.lastTime = now;
    // 切到后台再回来时 dt 会很大，截断以免相机或模拟一步跳太远
    this.onFrame(Math.min(rawDt, MAX_DT), rawDt);
  }
}

/** 帧数据推给 UI 的节流和 FPS 统计。 */
export class UiPushTimer {
  private uiTimer = 0;
  private frameCount = 0;
  private fpsTime = 0;

  /** 每帧调用；到推送时间时返回 true。fps：有新的统计值时为帧率，否则为 null。 */
  frame(rawDt: number): { push: boolean; fps: number | null } {
    this.frameCount++;
    this.fpsTime += rawDt;
    this.uiTimer += rawDt;
    if (this.uiTimer < UI_PUSH_INTERVAL) return NO_PUSH;
    this.uiTimer = 0;
    let fps: number | null = null;
    if (this.fpsTime >= FPS_INTERVAL) {
      fps = Math.round(this.frameCount / this.fpsTime);
      this.frameCount = 0;
      this.fpsTime = 0;
    }
    return { push: true, fps };
  }
}

const NO_PUSH = { push: false, fps: null } as const;
