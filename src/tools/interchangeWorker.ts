import { type FromPlanWorker, type ToPlanWorker, createPlanHost } from '../core/network/interchangeJob';

// 立交规划 Worker 的入口，只做消息转发。主线程按 Vite 的写法创建：
// new Worker(new URL('./interchangeWorker.ts', import.meta.url), { type: 'module' })

interface WorkerScope {
  postMessage(message: FromPlanWorker): void;
  onmessage: ((event: MessageEvent<ToPlanWorker>) => void) | null;
}

const scope = self as unknown as WorkerScope;
// MessageChannel 让出事件循环不受 setTimeout 的最小间隔限制
const channel = new MessageChannel();
const yieldNow = (): Promise<void> =>
  new Promise((resolve) => {
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(null);
  });
const handle = createPlanHost((m) => scope.postMessage(m), yieldNow);
scope.onmessage = (event) => handle(event.data);
