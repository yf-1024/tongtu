import type { HintText, StatusReading } from '../tools/EditorContext';
import { type NoticeTone, useUiStore, wheelDeviceForHints } from '../ui/store';

/** 提示类通知停留的时间；警告和错误不自动消失，留到玩家关掉或被新通知替换。 */
const NOTICE_MS = 6000;

/** 操作提示和顶部通知。 */
export class StatusText {
  /** 当前的操作提示；按设备写法不同时是函数，设备切换时重新求值。 */
  private hint: HintText = '';
  private noticeId = 0;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  /** 工具条上方的操作提示。 */
  setHint(text: HintText): void {
    this.hint = text;
    useUiStore.setState({ hint: typeof text === 'string' ? text : text(wheelDeviceForHints(useUiStore.getState())) });
  }

  /** 操作提示前面的读数；null 时不显示。 */
  setReading(reading: StatusReading | null): void {
    useUiStore.setState({ statusReading: reading });
  }

  /** 滚动操作切换或自动识别出另一种设备时，按新设备重新写一遍当前提示。 */
  refreshHint(): void {
    this.setHint(this.hint);
  }

  /** 屏幕顶部居中的通知；新通知替换旧通知。info 过 NOTICE_MS 自动消失，warn 和 error 一直留着。 */
  notify(text: string, tone: NoticeTone, detail?: string): void {
    const id = ++this.noticeId;
    useUiStore.setState({ notice: { id, text, tone, ...(detail ? { detail } : {}) } });
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    if (tone !== 'info') return;
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      if (useUiStore.getState().notice?.id === id) useUiStore.setState({ notice: null });
    }, NOTICE_MS);
  }

  /** 清掉当前通知（撤销、重做后旧操作的提示不再适用）。 */
  clearNotice(): void {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    if (useUiStore.getState().notice !== null) useUiStore.setState({ notice: null });
  }

  dispose(): void {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
  }
}
