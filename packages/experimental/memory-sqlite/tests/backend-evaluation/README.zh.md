# 本地记忆后端评估

[English](README.md) | 中文

这个包内诊断在一次性合成数据库上测量构建后的 SQLite 记忆服务。它不打开应用记忆、不调用模型，也不测浏览器渲染。[真实模型评估](../real-model-evaluation/README.zh.md) 负责提供方的提取与协调质量。

## 测量卡

| 字段 | 决定 |
|---|---|
| 入口 | 普通 Node 导入构建后的 `memory-sqlite`、`memory` 与 Cordis 包；测试启动器仅分配隔离子进程 |
| 数据集 | 通过 `remember` 写入 1k、10k 或 100k 条事实；15 条已标注事实，加上变化的英文背景陈述、64 节点图分组、置顶记录，以及约 90% 可读 / 10% 排除作用域记录 |
| 质量标注 | [fixtures.ts](fixtures.ts) 固定 18 个查询：4 个词汇、4 个改述、4 个短中文/缩写、2 个别名、2 个多跳、2 个无答案；16 个可回答案例定义完整相关事实集合 |
| 配置 | 本地磁盘 WAL、固定语义时钟、禁用维护/监听器/回填；比较默认本地词汇嵌入与关闭嵌入的消融，两种模式均保留图检索 |
| LLM 路径 | 配置启用 LLM 优先提取，但未挂载路由；仅检查无可用提供方时只存片段的路径。直接写入不测真实模型提取或协调决策 |
| 计时 | 测公共服务调用的进程内墙钟时间和进程 CPU 时间；打开、写入、首次召回、30 次热召回/编译/分页、完整分页、协调和重开分别计时 |
| 资源 | 生命周期检查点强制 GC 后的内存、进程峰值 RSS、数据库/WAL 字节；保留内存同时包含诊断的 UUID 集合、追踪、计时数组和提供方内存 |
| 正确性 | 有效时间/记录时间可见性、冲突、信任、编辑/历史、暂停/恢复、选择性遗忘、作用域隔离、客户端 ACL、分页及重开持久性 |
| 重复 | 默认一个独立进程；1k/10k 使用三个。子进程超时为十分钟。父进程即使在超时后也清理数据库 |
| 判定 | 输出原始诊断结果，不是校准后的 CI 性能阈值。任意正确性检查失败均设置退出码 1，同时保留报告 |

## 运行

在仓库根目录执行 `pnpm run build:artifacts` 后运行。比较计时期间不要并行运行构建、浏览器测试或性能工作进程。保留报告中的库哈希、版本、Node/CPU 元数据及原始样本。

```sh
pnpm exec esbuild packages/experimental/memory-sqlite/tests/backend-evaluation.perf.ts --bundle --platform=node --format=esm '--external:@moonweaveai/*' --packages=external --outfile=packages/experimental/memory-sqlite/.artifacts/backend-evaluation.mjs --log-level=error
node --expose-gc packages/experimental/memory-sqlite/.artifacts/backend-evaluation.mjs --sizes 1000,10000 --modes local,fts --repetitions 3 --out .artifacts/memory-backend-evaluation --revision "$(git rev-parse HEAD)"
node --expose-gc packages/experimental/memory-sqlite/.artifacts/backend-evaluation.mjs --sizes 100000 --modes local --repetitions 1 --out .artifacts/memory-backend-evaluation-100k --revision "$(git rev-parse HEAD)"
```

显式工作区 external 规则防止 esbuild 经由 TypeScript 路径别名替换为源码。子进程报告包含所有计时样本和最近秩 p50/p95；`runs.json` 记录起止时间、状态、耗时和报告路径。超时可能只留下日志；完成检索阶段后，也会在可选维护之前写入进度报告。要测有界维护，可在独立输出目录运行 `--sizes 250,500,1000 --modes local --repetitions 1 --maintenance --timeout-ms 19000`：三个子进程的期限将计时工作限制在一分钟内。加上 `--history-limits` 可检查 40 代版本链。

## 解读

报告进程级中位数、范围和样本数量。打开/重开与单次变更在每个子进程中只有一次观测；其 p95 不是可靠尾部估计。冷打开指新提供方/进程，不代表清空操作系统文件缓存。混合文本热查询轮换窄范围标注查询、常见背景词和中文词；图查询轮换标注路径和批量图种子。

Recall@5/10 是各案例相关集合中被召回的比例；MRR@10 使用首个相关结果。两个图案例共享一条三跳链，不能证明广泛图推理能力。无答案结果单独描述拒答行为：排序 API 可以有意返回 top-k 弱匹配。少量人工标注的合成类别不能证明真实世界准确率或模型质量。

本地向量路径扫描每条可见向量，并在限制候选前排序。图检索读取可见边集合，有实体种子时还读取事实/实体链接。`candidateLimit` 限制返回候选而非扫描工作。整合中的别名发现比较实体名称对。`getFactHistory` 最多返回 32 个遍历版本和 50 个生命周期事件，没有续页标记；历史检查成功不代表完整导出长版本链。
