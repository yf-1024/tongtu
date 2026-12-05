# issue 和 PR 的配图

规则见根 `AGENTS.md`"配图"。本页是做图和上传的命令。

## 三种图

| 图 | 怎么做 |
|---|---|
| 现象截图 | 游戏画面用 `tongtu.screenshot()`（Claude 在浏览器面板执行，DSH 用 `browser_evaluate`），见 [playtest.md](playtest.md)"页面脚本速查"，标出问题位置 |
| 示意图（车道、标线、相位、路线、几何） | 手写 SVG，渲染成 PNG 上传；不用 Mermaid |
| 逻辑流程图（状态、先后、互相等待） | Mermaid，写在正文里 |

改前改后的**数值对比**（耗时、检查次数、分档阈值、参数）用表格，不画示意图。

## 把 SVG 渲染成 PNG

用 Chrome 无头模式（`magick` 渲染不了中文）。这条路径不依赖浏览器面板：没有面板的会话（DSH、CI）照样出图。`--window-size` 设成 SVG 的宽高，`--force-device-scale-factor=2` 出两倍图：

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars \
  --force-device-scale-factor=2 --window-size=<宽>,<高> --screenshot="$PWD/<名>.png" "file://$PWD/<名>.svg"
```

同一份 SVG 既在对话里显示（`show_widget`），也渲染成 PNG 放进 issue 和 PR。写法要让两处都能用：

- 颜色写死，不用 CSS 变量；第一个元素是白色底（`<rect width="100%" height="100%" fill="#fff"/>`）。
- 文字同时带 class（`th` 或 `ts`）和 inline style（`fill`、`font-family:'PingFang SC'`、`font-size`）。

渲染后先看一眼图片再上传。

## 上传到 `pr-assets`

图片放孤立分支 `pr-assets` 的 `<issue 或 PR 号>/` 目录，不提交进任务分支：

```bash
git fetch origin pr-assets
git worktree add "$TMPDIR/pr-assets" pr-assets
mkdir -p "$TMPDIR/pr-assets/<号>" && cp <图片> "$TMPDIR/pr-assets/<号>/"
git -C "$TMPDIR/pr-assets" add <号> && git -C "$TMPDIR/pr-assets" commit -m "<号> 配图"
git -C "$TMPDIR/pr-assets" push origin pr-assets
git worktree remove "$TMPDIR/pr-assets"
```

正文引用：`![<说明>](https://github.com/yf-1024/tongtu/blob/pr-assets/<号>/<文件>?raw=true)`。
