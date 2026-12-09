/** pr-ready.mjs 用的判断函数：只处理字符串和检查记录，不访问 GitHub */

/** PR 标题开头的 `#<号>`，没有返回 null */
export function titleIssue(title) {
  const m = /^#(\d+)(?!\d)/.exec(title.trim());
  return m ? Number(m[1]) : null;
}

/** 正文第一行是 `Closes #<号>`，没有返回 null */
export function bodyClosesIssue(body) {
  const first = body.replace(/^\s*\n/, '').split(/\r?\n/, 1)[0];
  const m = /^Closes #(\d+)\s*$/.exec(first);
  return m ? Number(m[1]) : null;
}

/** 返回 { ok, message }：第一行写了 Closes，且号与标题一致 */
export function checkClosesLine(title, body) {
  const fromTitle = titleIssue(title);
  if (fromTitle === null) return { ok: false, message: `标题 "${title}" 不以 #<issue 号> 开头` };
  const fromBody = bodyClosesIssue(body);
  if (fromBody === null) return { ok: false, message: '正文第一行不是 "Closes #<issue 号>"' };
  if (fromBody !== fromTitle) return { ok: false, message: `正文 Closes #${fromBody} 与标题 #${fromTitle} 不一致` };
  return { ok: true, message: `正文第一行 Closes #${fromBody}，与标题一致` };
}

// 要求完整的链接或图片语法，避免正文里写到这些字样时被当成图
const IMAGE = /user-attachments\/(assets|files)\/|!\[[^\]]*\]\(/;

export function hasImage(text) {
  return IMAGE.test(text);
}

/** issue 正文里 "## 期望" 一节（到下一个 "## " 标题为止），没有该节返回空串 */
export function expectationSection(issueBody) {
  const m = /^## 期望[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(issueBody);
  return m ? m[1] : '';
}

/** issue 的"期望"一节出现"截图"时，PR 正文或评论里至少要有一张图（背景等其他节提到不算） */
export function checkScreenshot(issueBody, prBody, commentBodies) {
  if (!expectationSection(issueBody).includes('截图')) return { ok: true, message: 'issue 的期望一节没有要求截图' };
  if (hasImage(prBody)) return { ok: true, message: 'issue 要求截图，PR 正文里有图' };
  if (commentBodies.some(hasImage)) return { ok: true, message: 'issue 要求截图，PR 评论里有图' };
  return { ok: false, message: 'issue 要求截图，但 PR 正文和评论里都没有图（user-attachments 链接或 ![）；图必须放进 PR 正文' };
}

/** 检查记录（gh pr checks --json name,bucket,link）是否已全部结束 */
export function allFinished(checks) {
  return checks.length > 0 && checks.every((c) => c.bucket !== 'pending');
}

/** 全部结束后的结论：`check` 作业通过才算过；失败时列出失败作业 */
export function judgeChecks(checks) {
  const check = checks.find((c) => c.name === 'check');
  const failed = checks.filter((c) => c.bucket === 'fail' || c.bucket === 'cancel');
  if (check?.bucket === 'pass') return { ok: true, message: 'CI：check 作业通过', failed };
  const names = failed.map((c) => c.name).join('、');
  return {
    ok: false,
    message: check ? `CI 未通过：check 作业结论 ${check.bucket}，失败作业：${names || '无'}` : 'CI 未通过：没有 check 作业',
    failed,
  };
}

/** 从作业链接 https://github.com/<仓库>/actions/runs/<运行 id>/job/<作业 id> 取运行 id */
export function runIdOf(link) {
  const m = /\/actions\/runs\/(\d+)/.exec(link ?? '');
  return m ? m[1] : null;
}
