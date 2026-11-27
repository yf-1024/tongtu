import { describe, expect, it } from 'vitest';
import { SimClient } from '../sim/SimClient';
import { gridWithGateways } from '../sim/engine/testing';
import type { FromWorker, SimPort, ToWorker } from '../sim/worker/protocol';
import { createSimHost } from '../sim/worker/simHost';
import { FastForward } from './fastForward';

// 在同一进程里运行模拟的替身：消息排队，flush 时送达并回复，模拟 Worker 的异步往返。
class QueuePort implements SimPort {
  onmessage: ((event: { readonly data: FromWorker }) => void) | null = null;
  private readonly toWorker: ToWorker[] = [];
  private readonly toMain: FromWorker[] = [];
  private readonly host = createSimHost((msg) => this.toMain.push(msg));

  postMessage(message: ToWorker): void {
    this.toWorker.push(message);
  }

  flush(): void {
    while (this.toWorker.length > 0) this.host(this.toWorker.shift()!);
    while (this.toMain.length > 0) this.onmessage!({ data: this.toMain.shift()! });
  }
}

function setup(demandPerMinute = 120) {
  const port = new QueuePort();
  const client = new SimClient(port);
  client.init(gridWithGateways(3, 150, 100).g, { demandPerMinute }, 3);
  client.tick(0);
  port.flush();
  return { port, client };
}

/** 每帧一次 step 加一次往返，返回用了几帧。 */
function runFrames(ff: FastForward, port: QueuePort, limit = 1000): number {
  for (let frame = 1; frame <= limit; frame++) {
    if (ff.step()) return frame;
    port.flush();
  }
  throw new Error('快进没有结束');
}

describe('FastForward', () => {
  it('推进到目标模拟时间，每帧最多 4 s', () => {
    const { port, client } = setup();
    const start = client.latest()!.time;
    const ff = new FastForward(client, 100);
    const frames = runFrames(ff, port);
    expect(client.latest()!.time).toBeGreaterThanOrEqual(start + 100 - 0.1);
    expect(client.latest()!.time).toBeLessThanOrEqual(start + 100 + 1e-6);
    // 100 s / 4 s = 25 个请求，加上收尾的一帧
    expect(frames).toBeLessThanOrEqual(27);
  });

  it('暂停时也能快进', () => {
    const { port, client } = setup();
    client.setSpeed(0);
    const ff = new FastForward(client, 20);
    runFrames(ff, port);
    expect(client.latest()!.time).toBeGreaterThanOrEqual(19.9);
  });

  it('结果与按同样总时间逐帧推进的一致（车辆数）', () => {
    const a = setup();
    runFrames(new FastForward(a.client, 60), a.port);
    const b = setup();
    b.client.setSpeed(1);
    for (let k = 0; k < 2000 && b.client.latest()!.time < 59.95; k++) {
      b.client.tick(1);
      b.port.flush();
    }
    expect(a.client.latest()!.time).toBeCloseTo(b.client.latest()!.time, 6);
    expect(a.client.latest()!.count).toBe(b.client.latest()!.count);
  });
});
