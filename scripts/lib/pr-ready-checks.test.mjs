import { describe, expect, it } from 'vitest';
import {
  allFinished,
  bodyClosesIssue,
  checkClosesLine,
  checkScreenshot,
  judgeChecks,
  runIdOf,
  titleIssue,
} from './pr-ready-checks.mjs';

describe('Closes 第一行', () => {
  it('标题和正文号一致', () => {
    expect(checkClosesLine('#406 交付自查', 'Closes #406\n\n说明').ok).toBe(true);
  });
  it('第一行不是 Closes', () => {
    expect(checkClosesLine('#406 x', '说明\nCloses #406').ok).toBe(false);
    expect(bodyClosesIssue('Closes #406 并且别的')).toBeNull();
    expect(bodyClosesIssue('Fixes #406')).toBeNull();
  });
  it('号不一致或标题没号', () => {
    expect(checkClosesLine('#406 x', 'Closes #407').ok).toBe(false);
    expect(checkClosesLine('交付自查', 'Closes #406').ok).toBe(false);
    expect(titleIssue('#4061 x')).toBe(4061);
  });
  it('正文开头有空行仍取第一行有内容的行', () => {
    expect(bodyClosesIssue('\nCloses #5\r\nx')).toBe(5);
  });
});

describe('截图识别', () => {
  it('只在背景出现不算要求', () => {
    expect(checkScreenshot('## 背景\n- PR 缺截图被退回\n## 期望\n1. 新命令\n## 不做\n无', '', []).ok).toBe(true);
  });
  it('期望一节（含最后一节）出现才算要求', () => {
    expect(checkScreenshot('## 背景\n无\n## 期望\n- 附截图\n## 不做\n无', '', []).ok).toBe(false);
    expect(checkScreenshot('## 背景\n无\n## 期望\n- 附截图', '', []).ok).toBe(false);
    expect(checkScreenshot('## 期望\n- 附截图\n## 不做\n无', '![a](https://x/user-attachments/assets/1)', []).ok).toBe(true);
  });
  it('issue 没提截图不要求', () => {
    expect(checkScreenshot('## 期望\n无', '', []).ok).toBe(true);
  });
  it('正文或评论里有图', () => {
    expect(checkScreenshot('## 期望\n需要截图', '![a](https://github.com/user-attachments/assets/1)', []).ok).toBe(true);
    expect(checkScreenshot('## 期望\n需要截图', '', ['https://github.com/user-attachments/assets/1']).ok).toBe(true);
  });
  it('只在文字里提到字样不算图', () => {
    expect(checkScreenshot('## 期望\n需要截图', '用 user-attachments 链接或 ![ 语法', []).ok).toBe(false);
  });
  it('都没有图', () => {
    expect(checkScreenshot('## 期望\n需要截图', '文字', ['文字']).ok).toBe(false);
  });
});

describe('CI 判断', () => {
  const pass = { name: 'check', bucket: 'pass', link: 'https://github.com/o/r/actions/runs/123/job/9' };
  it('有进行中的作业时未结束', () => {
    expect(allFinished([])).toBe(false);
    expect(allFinished([pass, { name: 'x', bucket: 'pending' }])).toBe(false);
    expect(allFinished([pass, { name: 'x', bucket: 'skipping' }])).toBe(true);
  });
  it('check 通过才算过', () => {
    expect(judgeChecks([pass]).ok).toBe(true);
    const r = judgeChecks([{ ...pass, bucket: 'fail' }, { name: 'typecheck', bucket: 'fail', link: pass.link }]);
    expect(r.ok).toBe(false);
    expect(r.failed.length).toBe(2);
    expect(judgeChecks([{ name: 'x', bucket: 'pass' }]).ok).toBe(false);
  });
  it('取运行 id', () => {
    expect(runIdOf(pass.link)).toBe('123');
    expect(runIdOf(undefined)).toBeNull();
  });
});
