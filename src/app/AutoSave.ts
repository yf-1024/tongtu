import type { RoadNetwork } from '../core/network/RoadNetwork';
import { type NoticeTone, useUiStore } from '../ui/store';
import type { ClockState } from '../core/dayClock';
import { CLOCK_KEY, SAVE_KEY } from './savedWorld';

/** 路网变化后多久写一次存档（秒）：连续修路时只写最后一次。 */
const SAVE_DEBOUNCE_MS = 1000;

/** 自动保存到本地存储：路网变化后延迟写入，关闭页面前补写。enabled = false（测试场景、压力场景）时什么也不做。 */
export class AutoSave {
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onPageHide = (): void => {
    this.flush();
    this.saveClock();
  };

  constructor(
    private readonly enabled: boolean,
    private readonly network: () => RoadNetwork,
    private readonly notify: (text: string, tone: NoticeTone) => void,
    private readonly clock: () => ClockState,
  ) {}

  /** 关闭页面前把待写入的变更写掉。 */
  listenPageHide(): void {
    window.addEventListener('pagehide', this.onPageHide);
  }

  /** 保存失败通知的编号；之后存成功就撤掉它（错误通知不会自动消失）。 */
  private failedNoticeId: number | null = null;

  schedule(): void {
    if (!this.enabled) return;
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(true), SAVE_DEBOUNCE_MS);
    useUiStore.setState({ saveStatus: 'pending' });
  }

  /** 立即写存档；force = false 时只在有待写入的变更时写。 */
  flush(force = false): void {
    if (!this.enabled) return;
    const pending = this.saveTimer !== null;
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!pending && !force) return;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(this.network().toJSON()));
      // 之前保存失败的通知不会自动消失，这次存成功了就撤掉
      if (this.failedNoticeId !== null) {
        if (useUiStore.getState().notice?.id === this.failedNoticeId) useUiStore.setState({ notice: null });
        this.failedNoticeId = null;
      }
      useUiStore.setState({ saveStatus: 'saved' });
    } catch (err) {
      useUiStore.setState({ saveStatus: 'error' });
      this.notify(`自动保存失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      this.failedNoticeId = useUiStore.getState().notice?.id ?? null;
    }
  }

  /** 写时刻和锁定状态：关闭页面时、玩家锁定或跳转时调用；clock 不给时取当前时刻。写不进去时下次开局从默认时刻开始，不提示。 */
  saveClock(clock = this.clock()): void {
    if (!this.enabled) return;
    try {
      localStorage.setItem(CLOCK_KEY, JSON.stringify(clock));
    } catch (err) {
      console.error('时刻保存失败', err);
    }
  }

  /** 先补写待写入的变更和时刻，再取消关闭页面的监听。 */
  dispose(): void {
    this.flush();
    this.saveClock();
    window.removeEventListener('pagehide', this.onPageHide);
  }
}
