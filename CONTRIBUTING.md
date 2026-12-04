# 参与通途

## 反馈

- 缺陷：写清场景（`?scene=<名称>`）、操作步骤、期望和实际，带截图更好。
- 想法和玩法建议：说明要解决什么问题，不用先想实现。
- 先搜一下已有的 issue。

## 提交代码

- 先开 issue 说清楚要改什么，确认后再动手；一次 PR 只做一件事。
- 从 `main` 开分支。提交前跑 `npm run check:quick`；PR 上 CI 会跑 `check`，必须通过。
- 新功能带测试，修缺陷先补能复现的测试；测试分档和写法见 [docs/testing.md](docs/testing.md)。
- 改了玩法、界面或对外契约，同一次 PR 更新对应文档：玩法进 [docs/design/](docs/design/README.md)，模块契约进 [docs/modules/](docs/modules/README.md)，架构规则进 [docs/architecture.md](docs/architecture.md)。
- 架构和硬性规则（`src/core/` 不 import three、坐标与单位、变更集）见 [AGENTS.md](AGENTS.md)；新增依赖、改已有契约先讨论。

## 设计依据

道路、标线、信号、立交、用地的设计对照 [docs/standards/](docs/standards/README.md) 里的现行国家标准和行业标准；游戏偏离规范时在 PR 里写明偏离了哪一条、为什么。

## 许可证

贡献按 [AGPL-3.0-only](LICENSE) 授权。
