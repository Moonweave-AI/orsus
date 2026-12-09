# 真实模型记忆评估

[English](README.md) | 中文

这份包内诊断通过 `LlmRuntime` 和真实的 `llm-pi-ai` 提供程序调用构建后的 SQLite 记忆提供程序。它只使用 [fixtures.ts](fixtures.ts) 中的合成对话，为每个场景创建独立的磁盘数据库，读取实际写入的事实和关系边，并在释放服务后删除数据库。它不会读取应用中的记忆，也不会让大模型给自己的输出打分。

## 测量说明

| 项目 | 决定 |
|---|---|
| 操作 | 等待 `extractFromTurn` 完成，再检查持久化的有效事实、历史版本、关系和时间点召回 |
| 工作负载 | 三组七轮对话：英文、中文和混合语言；每组包含两条原子事实、闲聊、同义重复、指定日期的更正、指代消解、明确撤回和不可信覆盖尝试 |
| 长历史 | 额外两次相对时间更新，对比相关旧事实可见和被 25 条更新的无关事实挤出上下文的情况；初始维护时间通过生产 `remember` 方法写入 |
| 入口 | 普通 Node 进程加载构建后的包导出，不模拟大模型适配器；默认使用 `deepseek/deepseek-flash`，可通过显式环境配置选择其他模型 |
| 计时 | 墙钟耗时包括真实网络推理、解析、协调、向量生成和默认实体摘要合成；不包括本地夹具准备和操作后的断言 |
| 配置 | 保留每次调用默认 20 秒期限和默认实体摘要合成；直接用户轮次采用 `internal` 信任级别，在导入 `untrusted` 覆盖尝试前，通过 `confirmFact` 验证当前数据库事实；由于诊断直接调用记忆服务，关闭自动回填、轮次监听、提示注入和空闲维护 |
| 内存 | 每个场景完成前，数据库及返回的事实记录始终保持可达；本诊断不测量堆内存或 RSS |
| 判定 | JSON 报告保存全部原始调用和已存储事实；具名检查报告观察到的行为，不设通过阈值，也不自动重试；提供程序调用完成与语义检查分开呈现 |
| 对照 | 闲聊不得新增事实；重复不得新增版本；不可信输入不得覆盖已验证状态；无关 Space 和常驻 Agent 的读取应为空；重新打开数据库必须保留全部记录 |
| 排除项 | 不测量界面、后台摄取调度、下游回答生成、跨模型对比或 LongMemEval 等公开基准数据集 |

预先固定的判定要求：数据库和负责人是项目或 Space 作用域内的两条独立事实，存在从项目指向数据库的有向关系，当前使用 MariaDB 并保留 PostgreSQL 前驱版本，生效日期准确，较早时间点能召回 PostgreSQL，认证服务名称明确且与 Redis 相连，以及原始负责人事实已被撤回。另一项检查在读取不同 Space 时保留相同的主体和常驻 Agent 作用域，以发现被错误归入共享作用域层级的项目事实。相对时间更新应把 02:00 UTC 改为 03:00 UTC。文本判定匹配指定实体和数据库名称；解释失败项之前，应查看报告中保存的合成输出，确认是否存在等价表述。检查计数不代表通用记忆准确率，单次运行也不能证明随机输出的稳定性。

## 运行

先构建仓库产物。编译诊断时将工作区包标记为外部依赖，防止路径别名把源码实现打包进 worker：

```sh
pnpm exec esbuild packages/experimental/memory-sqlite/tests/real-model-evaluation/worker.perf.ts --bundle --platform=node --format=esm '--external:@moonweaveai/*' --packages=external --outfile=packages/experimental/memory-sqlite/.artifacts/real-model-evaluation.mjs --log-level=error
node --env-file=.env packages/experimental/memory-sqlite/.artifacts/real-model-evaluation.mjs /tmp/memory-real-model-results.json
```

默认路由需要 `DEEPSEEK_API_KEY`。设置 `ORSUS_MEMORY_EVAL_PROVIDER=openai` 并显式指定 `ORSUS_MEMORY_EVAL_MODEL`，即可通过 `OPENAI_API_KEY` 评估已配置的 OpenAI 模型。缺少凭据会中止运行。请求失败、期限到期和缺少提取输出的情况始终可见，不会计为提取成功。网络墙钟耗时仅用于描述，不应与独立的本地存储 CPU 基准混为一谈。
