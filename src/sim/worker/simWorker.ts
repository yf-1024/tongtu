import type { FromWorker, ToWorker } from './protocol';
import { createSimHost } from './simHost';

// 模拟 Worker 的入口，只做消息转发（docs/modules/sim-engine.md"SimClient 与 Worker"）。app 层按 Vite 的写法创建：
// new Worker(new URL('../sim/worker/simWorker.ts', import.meta.url), { type: 'module' })

interface WorkerScope {
  postMessage(message: FromWorker, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
}

const scope = self as unknown as WorkerScope;
const handle = createSimHost((message, transfer) => scope.postMessage(message, transfer));
scope.onmessage = (event) => handle(event.data);
