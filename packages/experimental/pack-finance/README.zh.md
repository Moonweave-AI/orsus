---
description: "金融领域包：基于 /cache 的量化 Python 工具链、只读时点行情 MCP 服务器、加载期交易密钥拒绝、永不允许的 trade/payment/transfer 护栏、回测有效性验证器、技能、模板与评测套件。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-finance

[English](README.md) | 中文

## 概述

领域包 `finance`：面向定量金融与权益研究的只读声明式组合，集成位于 `/cache` 上的 `pixi` 量化工具链（`numpy`、`pandas`、`scipy`、`statsmodels`、`scikit-learn`、Qlib、vectorbt、LEAN、OpenBB、pandas-ta），在 SEC EDGAR、FRED、AKShare/Baostock、经凭据网关路由的 Tushare/Polygon/Databento 及 CCXT 公开端点上强制执行 `asOf` 的时点 `market-data` MCP 服务器（`ctx.financeMarketData` 与 `./mcp`），加载期交易密钥拒绝、`never` 类别的 `trade`/`payment`/`transfer` 护栏、`finance-backtest` 验证器、四项 Agent Skills、角色职责模板及确定性评测套件。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选用

适用于执行公司基本面财报拆解、财报简报、量化因子研究、回测有效性审计或只读组合风险报告的智能体。把 `cordis.patch.yml` 加入智能体配置，挂载共享 `/cache` 卷，并在 `@moonweaveai/cantilune-experimental-bench` 的 `suites` 中列出 `@moonweaveai/cantilune-experimental-pack-finance/suite` 来运行评测。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| 原子能力、MCP 服务器与时点截断接线 | `cordis.patch.yml` | 挂载 `evidence`、`verify`、`research-loop`、`pack-finance` 与 `market-data` stdio MCP 客户端 |
| 系统工具与 `/cache` 目录布局 | `image/Dockerfile` | `FROM ${PARENT_IMAGE}`，安装 OpenBLAS、HDF5、ICU/OpenSSL、SQLite、编译工具与 `/cache/{pixi,uv,qlib,openbb,lean,numba}` |
| 量化 Python 工具链 | `pixi.toml` | 基于 `/cache` 声明 `numpy`、`pandas`、`scipy`、`statsmodels`、`scikit-learn`、`pyqlib`、`vectorbt`、`lean`、`openbb`、`pandas-ta`、`akshare`、`baostock` 与 `ccxt` |
| 只读时点行情服务与 MCP 服务器 | `src/market-data/`、`src/mcp.ts`（`./mcp`、`./mcp-server`） | SEC EDGAR（全文检索/申报/XBRL）、FRED/ALFRED、AKShare/Baostock（A 股与港股）、经凭据网关的 Tushare/Polygon/Databento 及仅公开端点的 CCXT；每次查询强制 `asOf` |
| 交易与资金划转硬护栏 | `src/safety/guard.ts` | 加载期拒绝带交易权限的交易所/券商密钥（`FINANCE_TRADING_KEY_REFUSED`）；经 `ctx.autonomy` 与 `tools/pre-execute` 永久阻断 `trade`、`payment`、`transfer` |
| 回测有效性及泄漏检查器 | `src/backtest/validity.ts` | 检查前视偏差、截断泄漏、训练/测试泄漏、幸存者偏差与手续费/滑点/融券成本；向 `ctx.verifiers` 注册 `finance-backtest` 并桥接 `data` 验证器 |
| 内置 Agent Skills | `skills/*/SKILL.md` | `company-teardown-filings`、`factor-research-leakage`、`portfolio-risk-report`、`earnings-brief` |
| 角色与职责模板 | `src/templates.ts` | 三项只读研究角色（`equity-analyst`、`quant-researcher`、`risk-analyst`）与三项常驻职责，零交易或资金划转权限 |
| 评测套件 | `eval/manifest.json`、`eval/tasks.json`、`src/suite.ts` | 同步加载器（零顶层 `await`），提供财报问答、回测有效性、PortBench 流水线与截断泄漏探针的无密钥评分器 |

### 最新评测结果

确定性夹具套件（`pack-finance` v1，共 8 项任务，覆盖内部财报问答、回测有效性清单、PortBench 风格流水线任务与时点截断泄漏探针；阈值 `minPassRate: 0.85`、`maxCostUsd: 2`，预计成本 `1.20 USD`）。无密钥单元测试、适配器、安全护栏、验证器、MCP 与评分器校验已在本地通过；在线模型战役基线尚未记录。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`resolveFinanceConfig` 校验全部部署参数，并在任何服务或工具注册之前运行 `assertNoTradingKeys`；一旦配置中的密钥描述符或进程环境变量包含交易、提现、划转、保证金或未经只读声明的交易所/券商凭据，即抛出 `FINANCE_TRADING_KEY_REFUSED`。`MarketDataServiceImpl` 在限速只读的 `FinanceHttpClient` 上组合五个模块化适配器：SEC EDGAR（按 `filingDate <= asOf` 与 XBRL `filed <= asOf` 过滤）、FRED/ALFRED（按 `realtime_start <= asOf` 与 `date <= asOf` 过滤）、AKShare/Baostock（按 `tradeDate <= asOf` 与 `announceDate <= asOf` 过滤）、经凭据网关路由的 Tushare/Polygon/Databento（未配置网关或传入明文密钥时以 `FINANCE_CREDENTIAL_GATEWAY_REQUIRED` 显式失败），以及仅限公开端点的 CCXT（私有端点以 `FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED` 拒绝，历史截断下的实时快照以 `FINANCE_AS_OF_UNSUPPORTED` 拒绝）。`decideFinancePreExecute` 在 `tools/pre-execute` 上硬拒绝 `trade`、`payment` 与 `transfer`，并与 `ctx.autonomy` 分类器及 sink gate 协同生效。`checkBacktestValidity` 驱动 `finance-backtest` 验证器并导出桥接内置 `data` 验证器的 `toDataVerifierArtifact`。`src/suite.ts` 使用 `readFileSync` 同步加载 `eval/manifest.json`，不含任何顶层 `await`。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包的布局，以及如何扩展领域包。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值和成本上限。
- [证据子系统](../evidence/README.zh.md)：主张账本、内容寻址来源和导出。
- [验证器子系统](../verify/README.zh.md)：`data` 前视/幸存者规则与自定义验证器。

<a id="model-experience"></a>
## 模型体验

### finance 包

#### 模型看到什么

通过 `cordis.patch.yml` 挂载后，模型获得四项内置 Agent Skills（`company-teardown-filings`、`factor-research-leakage`、`portfolio-risk-report`、`earnings-brief`）、与 `verify` 的 `data` 验证器并列的 `finance-backtest` 验证器、针对 `trade`/`payment`/`transfer` 的硬 `tools/pre-execute` 拒绝，以及在配置 `DSH_FINANCE_MCP_CONFIG` 后暴露的 11 个只读时点 `market_data_*` MCP 工具（标注只读并附不可信外部数据及非投资建议警示）。

#### Token 影响

挂载 `ctx.skills` 后四项技能摘要进入技能目录；启用 `market-data` MCP 服务器后会向会话工具目录加入 11 个只读工具模式。

#### KV 缓存影响

本包不追加每轮系统提示词，也不修改先前的会话消息，因此已有的提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **镜像固定值是占位。** `eval/manifest.json` 引用 `cantilune/pack-finance` 的全零摘要，直到镜像构建并记录真实摘要。
- **尚未提交 `pixi.lock`。** 发布固定生产环境前需在目标 Linux 镜像构建器中运行 `pixi lock`。
- **仅限研究；交易与资金划转永久排除。** 带交易权限的交易所/券商密钥在加载期即被拒绝，`trade`、`payment`、`transfer` 永久保持 `never` 类别。
- **模型训练截断披露。** 时点截断会阻断截断后的工具数据，但报告仍须明确标注 `asOf`，因为模型训练数据可能包含之后发生的事实。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

可选付费数据源（`tushare`、`polygon`、`databento`）严格经由宿主机凭据网关（`credentialGatewayBaseUrl`）路由，确保 API 密钥永不进入智能体环境。

</details>
