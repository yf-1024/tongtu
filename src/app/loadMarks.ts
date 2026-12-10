// 开局各阶段的时间点：写进浏览器的 performance 时间线（开发者工具"性能"面板的 Timings 一栏可见），
// 控制台里用 performance.getEntriesByType('mark') 读，时间从页面开始导航算起。只记第一次，换地图不再记。
// 阶段顺序：脚本开始 → 读档 → 几何 → 车道图发出 →（等浏览器出第一帧）首帧开始 → 道路网格 → 首帧 → 首份快照（Worker 建好模拟、推进了第一批）。
// 页面在后台时浏览器不出帧，"首帧开始"会推迟；道路网格、首帧的耗时要从"首帧开始"算。
// 只对读档和测试场景有意义：压力场景开局是空路网，之后才生成，它的耗时看状态栏提示（stress.ts 的 stressNotice）；
// 空路网开局时"道路网格"要到第一次修路才记。

// 加载画面在 index.html 里；到达这些阶段时更新它的状态文字，首帧后淡出并移除。
const STATUS_TEXT: Record<string, string> = {
  脚本开始: '正在读取存档…',
  读档: '正在生成道路几何…',
  几何: '正在绘制道路…',
};

const done = new Set<string>();

function updateLoading(stage: string): void {
  const box = document.getElementById('loading');
  if (!box) return;
  if (stage === '首帧') {
    box.classList.add('done');
    box.addEventListener('transitionend', () => box.remove(), { once: true });
    // 页面在后台时不触发过渡，保底移除
    setTimeout(() => box.remove(), 1000);
    return;
  }
  const text = STATUS_TEXT[stage];
  const status = document.getElementById('loading-status');
  if (text && status) status.textContent = text;
}

export function markLoad(stage: string): void {
  if (done.has(stage)) return;
  done.add(stage);
  performance.mark(`tongtu:${stage}`);
  updateLoading(stage);
}
