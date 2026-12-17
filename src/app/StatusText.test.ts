import { beforeEach, describe, expect, it } from 'vitest';
import { useUiStore } from '../ui/store';
import { StatusText } from './StatusText';

describe('StatusText 工具通知', () => {
  let status: StatusText;
  beforeEach(() => {
    status = new StatusText();
    useUiStore.setState({ notice: null });
  });

  it('清掉当前工具发的错误通知', () => {
    status.notify('失败', 'error', undefined, 'zoning');
    status.clearToolNotice('zoning');
    expect(useUiStore.getState().notice).toBeNull();
  });

  it('其他工具、非工具来源的通知不清', () => {
    status.notify('失败', 'error', undefined, 'road');
    status.clearToolNotice('zoning');
    expect(useUiStore.getState().notice?.text).toBe('失败');
    status.notify('存档失败', 'error');
    status.clearToolNotice('zoning');
    expect(useUiStore.getState().notice?.text).toBe('存档失败');
  });
});
