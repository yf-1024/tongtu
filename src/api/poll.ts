import type { CallResult } from './types';

// 定期查询：调用一次，收到结果后等 interval 真实秒再调下一次；调用 RETRY_AFTER 秒还没结果就重发，晚到的旧结果丢弃。

/** 查询等这么久（真实秒）还没结果就重发。 */
const RETRY_AFTER = 5;

export interface PollHandle {
  /** 停止轮询；已发出的查询结果不再回调。 */
  stop(): void;
}

export function startPoll(
  call: (name: string, args: unknown) => Promise<CallResult>,
  name: string,
  args: unknown,
  intervalSeconds: number,
  callback: (result: CallResult) => void,
): PollHandle {
  if (!(intervalSeconds > 0) || !Number.isFinite(intervalSeconds)) throw new Error(`poll 的间隔应为大于 0 的秒数，收到 ${intervalSeconds}`);
  let serial = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = (): void => {
    if (stopped) return;
    const mine = ++serial;
    clearTimeout(timer);
    timer = setTimeout(tick, RETRY_AFTER * 1000);
    call(name, args).then(
      (result) => done(mine, result),
      (err: unknown) => done(mine, { ok: false, errors: [{ path: '', message: err instanceof Error ? err.message : String(err) }] }),
    );
  };
  const done = (mine: number, result: CallResult): void => {
    if (stopped || mine !== serial) return;
    callback(result);
    clearTimeout(timer);
    timer = setTimeout(tick, intervalSeconds * 1000);
  };
  tick();
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
