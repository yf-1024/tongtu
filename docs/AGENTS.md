# docs/AGENTS.md：文档标准

本文规定文档放在哪、写什么、怎么写。决策记录自己的规则在 [.agents/notes/README.md](../.agents/notes/README.md)，本文不重复。

## 一个事实一个家

每个事实只在一处写全，别处只放链接。

| 位置 | 负责什么 | 不放什么 |
|---|---|---|
| 根 `AGENTS.md` | 每个会话都要带在上下文里的规则和命令，每条一到三行，附链接 | 故事、示例、只在特定情形用的流程、从别处复制的正文 |
| [design/](design/README.md) | 玩法设计：玩家能做什么、规则是什么；README 放定位、设计支柱、画面和路线图并列出各页，其余按玩法领域一页；超过上限时按子主题拆页，新页必须列进 README 的"各页" | 代码结构、实现取舍 |
| [architecture.md](architecture.md) | 总图：分层、依赖方向、坐标与单位、数据流、硬性规则 | 模块内部的类型和语义（放模块页）、决策理由（放决策记录） |
| 模块页（`docs/modules/`，主页列出各自的子页） | 一个模块一页：对外契约、语义、规则和参数、限制、扩展点；超过上限时按子主题拆成 `<模块>-<子主题>.md` | 流程叙述、历史、决策理由 |
| [testing.md](testing.md) | 测试分档、写测试的规则、怎么跑 | 规则的理由（链接决策记录） |
| [process/](process/worker-delivery.md) | 开发流程：[交付流程](process/worker-delivery.md)、[CI](process/ci.md)、[试玩清单](process/playtest.md) | 规则理由（链接决策记录） |
| [generated/catalog.md](generated/catalog.md) | 生成的目录：场景、横断面预设、模拟配置默认值（`node scripts/gen-doc-catalog.mjs` 生成，`npm run verify-catalog` 检查新鲜度） | 任何手写内容 |
| [glossary.md](glossary.md) | 术语表：一个概念一个词，一句话定义，链接到定义所在页 | 展开的解释 |
| `docs/cookbook/` | 分步指南，每步带验证命令或检查点 | 设计理由（链接决策记录） |
| [决策记录](../.agents/notes/README.md) | 为什么这样、放弃了什么、怎么验证；新阶段的方案和已定的决定以提案起步 | 决定交付后用"应该"写的要求口吻 |
| `docs/tasks/` | 大任务的说明，只在任务分支里，交付时删除 | 交付后还要读的内容（搬进上面各自的家） |
| [standards/](standards/README.md) | 国内规范原文，设计依据 | 我们自己的解读（写进决策记录，并引用条文号） |

拿不准放哪一层，选最低一层（离代码最近的）。

## 写法

- **只写当前态**。文档描述现在是什么，不写"以前是、后来改成"，不写"已实现""将来会"类状态标注（状态会过期，只写在 design/README.md 路线图的"状态"列和台账里）。历史放提交说明和决策记录。
- **规则写在家里，理由链到决策记录**，不在相邻位置重复理由。
- **不手抄生成得出的内容**：场景列表、预设列表、配置常数这类，以代码为准；需要列出时链接到 [generated/catalog.md](generated/catalog.md)。
- **结论先行**，写主体不写过程：不写推导步骤、被放弃的局部做法、测试走查。
- **每段一个意思**。一段里塞多条规则时拆成列表；强调只用在改变行为的那一句。
- 文档里提到代码，写文件路径加符号名（`src/sim/engine/ramp/rampMerge.ts` 的 `soften`），不写行号。模块页里的路径和符号名由 `npm run verify-module-refs` 检查（例外登记在 `scripts/module-refs-ignore.json`）。
- 术语用 `docs/glossary.md` 里的词，不在各文档里另起名字；首次出现可链到术语表。
- 链接用相对路径的 Markdown 链接；不用纯文字或编号指代别的文档。`npm run verify-links` 检查文件和标题锚点是否存在（`archived/` 和 `docs/standards/` 原文除外）。
- 不写比喻、暗语、"同上"。

## 字数上限

常驻上下文和高频读取的文档有上限，超出时先搬走、再压缩，最后才抬上限。上限在 `scripts/doc-budgets.manifest.json`（单位字节，精确路径条目优先于通配），`npm run verify-doc-budgets` 检查，并入 `npm run check`。上限 = 实际体量加约 10% 余量：

| 文件 | 上限 |
|---|---|
| 根 `AGENTS.md` | 5.4 KB / 60 行 |
| `docs/AGENTS.md` | 5.6 KB |
| `docs/architecture.md` | 11 KB |
| `docs/design/*.md` | 每页 5.9 KB |
| `docs/testing.md` | 8.6 KB |
| `docs/process/worker-delivery.md` | 5.1 KB |
| `.agents/skills/worker/SKILL.md` / `router/SKILL.md` | 11.6 KB / 17.8 KB |
| `docs/modules/*.md` | 每页 11.3 KB；`sim-engine.md` 19.7 KB |
| `docs/cookbook/*.md` | 每页 8.3 KB |

## 同步更新

- 改了模块的对外契约，同一次提交更新对应模块页（落地后）和 `architecture.md` 里受影响的句子。
- 改了玩法规则，同一次提交更新 `docs/design/` 里对应的页；阶段验收通过时改 `docs/design/README.md` 路线图的"状态"列。
- 新增或重命名文档，同一次提交更新所有指向它的链接，并过 `npm run check`。
- 任务交付时，任务说明里长期有效的内容搬进各自的家，任务说明文件删除。源码注释里的"见某文档"只指向长期文档（`docs/design/`、`architecture.md`、模块页、决策记录）。

## 自查清单

同一句话别处是否也有（留一处，其余改链接）；是否有状态词（"已实现""暂时""以后"）；是否有代码里能查到的手抄清单；术语是否与术语表一致。
