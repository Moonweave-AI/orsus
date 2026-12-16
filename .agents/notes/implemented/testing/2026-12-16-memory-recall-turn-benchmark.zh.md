# Agent Note: Tier-0 嵌入式记忆召回与回复路径异步写入基准

Status: implemented

[English](2026-12-16-memory-recall-turn-benchmark.md) | 中文

## 问题

Orsus 在本地 `node:sqlite` 中零外部服务运行嵌入式记忆引擎（`@moonweaveai/orsus-experimental-memory-embedded` 与 `@moonweaveai/orsus-experimental-memory-pipeline`）。当本地存储增长到 50,000 条活跃事实时，轮次开始时的召回仍须保持快速响应（p95 `<= 300 ms`，`PF-2`），且回复路径上的记忆写入必须保持异步，使后台提取或落盘绝不阻塞助手回复完成（附加等待为 `0 ms`）。此外，桌面端启动时预创建隐藏的全屏控制条与显示器覆盖层窗口的额外耗时须控制在 `+100 ms` 以内（`PF-4`）。

## 决策

[memory-recall-turn.bench.ts](../../../../benchmarks/memory-recall-turn/memory-recall-turn.bench.ts) 在三个全新的已编译纯 Node 工作进程（[memory-recall-turn.worker.ts](../../../../benchmarks/memory-recall-turn/memory-recall-turn.worker.ts)）中门禁校验 Tier-0 嵌入式召回与回复路径异步写入，直接导入 `@moonweaveai/orsus-experimental-memory-embedded`、`@moonweaveai/orsus-experimental-memory-pipeline`、`@moonweaveai/orsus-experimental-memory-math` 和 `@moonweaveai/orsus-session` 的已构建 `lib/` 入口，不使用 TypeScript 加载器。

### 工作负载与计时边界

每个工作进程创建私有临时目录，通过 `openEmbeddedDatabase` 打开 WAL 模式 SQLite 数据库，在单次 `BEGIN IMMEDIATE` 事务内根据经评审的源码常量向 `fact_versions` 和 `memory_fts` 写入 50,000 条确定性活跃事实（包含均匀分布的 30 条目标探针事实），关闭写入句柄后再通过 `createEmbeddedMemoryStorage` 重新打开。完成 5 次不计时的预热查询后，工作进程执行 30 次计时的 `MemoryPipeline.search` 调用（`retrieval_mode: 'bm25_only'`、`evidenceMode: 'fact'`、`disable_reranker: true`、离线 Tier-0 模型端口）并验证 30/30 探针命中。随后对比关闭与启用 `SessionFlushLifecycleController` 时各 40 轮回复（`turn/start`、`user/message`、`turn/end`），在后台 `executeFlush` 模拟 25 ms 异步延迟的前提下验证 `syncFlushBlocks === 0` 并测量截断至非负的 p95 回复轮次差值。

### 内存端点与预算

每个工作进程向 `recordPeakMemory` 上报整进程峰值 RSS（`process.resourceUsage().maxRSS / 1024`），并向 `recordTimings` 上报 `Tier-0 recall p50 (50k facts)`、`Tier-0 recall p95 (50k facts)`、`30 recalls total`（含进程 `cpuMs`）与 `reply p95 delta (retain on vs off)`。[budgets.ts](../../../../benchmarks/memory-recall-turn/budgets.ts) 设定的参考机期望为 `recallP50Ms: 40`（`ciTimeBudget` = `100 ms`）、`recallP95Ms: 120`（`ciTimeBudget` = `300 ms`，强制执行 `PF-2`）以及 `retainReplyDeltaP95Ms: 2`（`ciTimeBudget` = `5 ms`，严格低于 25 ms 模拟后台落盘）。共用分位数工具沉淀在 [latency.ts](../../../../benchmarks/support/latency.ts)。

### 桌面端预创建窗口启动测量（`PF-4`）

预创建 Electron 控制条与分屏覆盖层窗口需要带原生窗口服务器的实时 Electron 主进程，无头纯 Node CI 基准运行器无法承载。依据第 06 章对非 CI 主进程启动路径的规则，`PF-4` 在 `apps/desktop/src/main.ts` 和 `apps/desktop/src/screen-shell.ts` 中通过 `ORSUS_DESKTOP_TIMINGS=1`（`process.hrtime.bigint()`）埋点并在桌面端验收中验证。在 Apple Silicon（`darwin arm64`，Node `v26.12.0`）上连续三组配对顺序启动中，`desktop.main-window-create` 中位数为 63.480 ms（`ORSUS_DESKTOP_MINIMAL=1`）对比 59.318 ms（`ORSUS_DESKTOP_MINIMAL=0`），`screen.shell-start` 中位数为 0.199 ms，`desktop.screen-shell-init` 中位数为 29.840 ms（最差 32.266 ms），远低于 `+100 ms` 预算。

## 校准证据

2026-12-16 在 Apple M5（`arm64`，Node `v26.12.0`）上运行了三组全新工作进程采样（每次采样 50,000 条活跃事实、30 次计时 Tier-0 召回且 30/30 探针命中、40 组配对回复轮次）。

| 测量项 | 3 次采样中位数 | 采样区间 | CI 预算 |
|---|---:|---:|---:|
| 50k 事实 Tier-0 召回 p50（ms） | 79.945 | 43.467–84.409 | 100 |
| 50k 事实 Tier-0 召回 p95（ms） | 122.477 | 106.496–125.353 | 300 |
| 50k 事实 Tier-0 召回最大值（ms） | 137.004 | 128.146–274.084 | — |
| 30 次召回总墙钟 / CPU（ms） | 2653.645 / 2220.249 | 1701.538–2765.930 / 1589.642–2231.823 | — |
| 异步写入关 / 开回复 p95（ms） | 0.468 / 0.386 | 0.193–0.594 / 0.313–0.611 | — |
| 回复 p95 增量（ms） | 0.017 | 0.000–0.193 | 5 |
| 整进程峰值 RSS（MB） | 95.9 | — | — |

## 备选方案

- 基于录制 LLM 会话或实时向量工作进程测基准：会引入网络与 GPU 波动，无法在无密钥 CI 运行器稳定执行；Tier-1 本地向量与重排延迟仍由包级诊断覆盖。
- 在 `vitest.bench.config.ts` 中启动真实 Electron 二进制：在无显示服务器的 Linux CI 运行器上不可用，且会将 Electron 进程冷启动抖动混入 Node 基准预算；按需开启的 `ORSUS_DESKTOP_TIMINGS=1` 埋点可在桌面验收中准确隔离主进程窗口创建开销。

## 后果

每次 CI 基准运行都会针对已编译 `lib/` 产物强制校验 50k 事实 Tier-0 召回 300 ms 上限及回复路径非阻塞写入保证，而桌面验收持续对照 `+100 ms` 预算追踪 `desktop.screen-shell-init` 预创建窗口耗时。
