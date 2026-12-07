# 编写领域包

[English](writing-a-domain-pack.md) | 中文

领域包是一个实验性包，把某个领域的工具、环境层、技能和评测集作为文件打包；它自己不注册插件。[研究引擎笔记](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.zh.md)记录了领域包保持声明式的原因。`pnpm run gen-pack <name>` 写出下面的布局并注册该包；各步骤负责替换每个占位内容。

## 包布局

| 路径 | 内容 |
|---|---|
| `cordis.patch.yml` | 本包添加的原子能力、MCP 服务器和预设，以 `insert` 条目表示 |
| `image/Dockerfile` | `FROM ${PARENT_IMAGE}`（按摘要固定的 `env-core` 或 `env-gui` 引用）加上仅限系统工具 |
| `pixi.toml`、`pixi.lock` | 语言工具链，在共享的 `/cache` 卷上解析；`pyproject.toml` 和 `uv.lock` 起同样作用 |
| `skills/<skill>/SKILL.md` | Agent Skills 格式的技能 |
| `eval/manifest.json`、`eval/tasks.json` | 评测：套件 id、镜像、预设、阈值、成本估算和任务 |
| `src/index.ts`、`src/suite.ts` | 包名，以及 `bench` 加载的套件模块 |
| `README.md`、`README.zh.md`、`README.i18n.yaml` | 能力表、最新评测结果、模型体验和已知限制 |

## 1. 生成脚手架

1. 运行 `pnpm run gen-pack <name>`。名称为小写短横线形式，不带 `pack-` 前缀；包名为 `@moonweaveai/cantilune-experimental-pack-<name>`，位于 `packages/experimental/pack-<name>`。生成器拒绝无效名称或已存在的目录，且从不覆盖文件。
2. 运行 `pnpm install` 让工作区链接该包，然后在 `packages/experimental/README.md` 和 `README.zh.md` 的表格中添加一行。
3. 用 `pnpm run -s verify-package-meta` 和 `pnpm run -s verify-package-dependencies` 验证。

## 2. 填充各层

1. 把系统软件包加入 `image/Dockerfile`；语言栈放在 `pixi.toml` 中并运行 `pixi lock`。
2. 在 `cordis.patch.yml` 中列出本包的原子能力、按摘要固定的 MCP 服务器和预设。
3. 用本包的技能替换占位技能。通过现有注册表注册角色和职责模板，并为每个敏感工具声明动作类别。
4. 用 `pnpm run -s verify-cordis-config` 验证。

## 3. 声明评测

1. 把清单的 `image` 设为已构建的包镜像的按摘要固定引用。脚手架的全零摘要能通过校验，但不指向任何镜像。
2. 用本包的任务替换 `eval/tasks.json`。每个任务有不含空白和 `|` 的 `id`、`prompt`，以及评分器读取的可选 `data`。
3. 依据本包自己的首次基线设置 `thresholds.minPassRate`、`thresholds.maxCostUsd` 和 `costPerTaskUsd`，不要采用已发布的数字。
4. 当答案不是精确字符串时，用本包的评分器替换 `src/suite.ts` 中的 `exactAnswerGrade`。
5. 在 bench 插件的 `suites` 中列出 `<package>/suite`，然后调用 `evaluatePack(ctx.bench, suite)`。它返回该运行和结论；未完成、低于 `minPassRate` 或成本高于 `maxCostUsd` 的运行不通过。
6. 用 `pnpm exec vitest run packages/experimental/pack-<name>` 验证。脚手架的测试在不调用模型的情况下加载套件及其任务。

## 4. 文档与检查

1. 在 README 的能力表和最新评测结果中记录能力；在相同行更新中文 README，并运行 `pnpm run verify-translation-pairing --write packages/experimental/pack-<name>/README.md`。
2. 对新包运行[新增包](adding-a-package.zh.md)中的检查。
