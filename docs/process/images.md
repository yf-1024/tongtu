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

## 上传：`gh --attach`

图片不提交进任务分支，用 `gh` 的 `--attach` 上传（需要 `gh` 2.99.0 以上）。`gh` 把文件传到 GitHub，并把正文里指向本地文件的引用改写成上传后的地址。正文里先写 `![<说明>](./<文件>)`，同一个文件再用 `--attach` 传一次：

```bash
gh pr create --title "<标题>" --body-file body.md --attach ./shot.png
gh issue create -t "<标题>" -F body.md -l 排队 -l <档位> --attach ./shot.png
gh issue comment <号> -b "<说明>" --attach './shot.png#<图片说明>'
```

- 正文没引用的附件会追加在正文末尾；`#` 后面是图片说明文字，`--attach` 可以重复，每条命令最多 50 个文件。
- `--body-file` 里的相对路径相对于该文件所在目录，找不到时再按当前目录找，所以图片和正文文件放在同一个目录最省事。
- 已发出的 issue、PR 正文补图用 `gh issue edit <号> --attach ...`、`gh pr edit <号> --attach ...`。
- 上传后的地址是 `github.com/user-attachments/assets/...`：仓库私有时只有有权限的人能打开，不登录访问返回 404。
- 只支持图片和视频。README 这类仓库里的文件用图，要把图片提交进仓库（放 `docs/images/`），不能用上传的地址。
