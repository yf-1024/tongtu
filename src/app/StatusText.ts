import type { HintText, StatusReading } from '../tools/EditorContext';
import { type NoticeTone, useUiStore, wheelDeviceForHints } from '../ui/store';

/** 通知在状态栏上停留的时间。 */
const NOTICE_MS = 6000;

/** 状态栏的操作提示和通知。 */
export class StatusText {
  /** 当前的操作提示；按设备写法不同时是函数，设备切换时重新求值。 */
  private hint: HintText = '';
  private noticeId = 0;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  /** 状态栏左侧的操作提示。 */
  setHint(text: HintText): void {
    this.hint = text;
    useUiStore.setState({ hint: typeof text === 'string' ? text : text(wheelDeviceForHints(useUiStore.getState())) });
  }

  /** 状态栏操作提示左侧的读数；null 时不显示。 */
  setReading(reading: StatusReading | null): void {
    useUiStore.setState({ statusReading: reading });
  }

  /** 滚动操作切换或自动识别出另一种设备时，按新设备重新写一遍当前提示。 */
  refreshHint(): void {
    this.setHint(this.hint);
  }

  /** 状态栏中间的通知，NOTICE_MS 后自动消失；新通知替换旧通知。 */
  notify(text: string, tone: NoticeTone): void {
    const id = ++this.noticeId;
    useUiStore.setState({ notice: { id, text, tone } });
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      if (useUiStore.getState().notice?.id === id) useUiStore.setState({ notice: null });
    }, NOTICE_MS);
  }

  dispose(): void {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
  }
}
