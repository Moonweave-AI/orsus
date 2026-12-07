---
description: "科学领域包：基于共享 /cache 的 pixi 科学工具链、带 SHA-256 证据来源描述符的只读科学连接器 MCP 服务器、Lean 4 与 Z3 验证器、技能、角色与职责模板，以及评测套件。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-science

[English](README.md) | 中文

## 概述

领域包 `science`：声明式科学研究组合包，包含基于共享 `/cache` 卷的 `pixi` 工具链清单、缓存友好的系统镜像层、覆盖 NCBI Entrez、UniProt、RCSB PDB、AlphaFold DB、ChEMBL、Reactome、ClinicalTrials.gov 与 Galaxy 的统一只读科学连接器服务与 MCP stdio 服务器（`ctx.scienceConnectors` 与 `./mcp`，输出兼容 `ctx.evidence` 的 SHA-256 序列与结构哈希来源描述符）、配合 Lean 4 和 Z3 形式化验证辅助函数的 `science-hash` 验证器、四项内置 Agent 技能、角色与职责模板，以及由 `bench` 运行的确定性评测套件。物理实验仪器控制不在本包范围内。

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

适用于从事计算生物学、结构生物信息学、化学信息学、形式化数学验证或科学文献抽取的智能体。把 `cordis.patch.yml` 加入智能体配置，挂载共享 `/cache` 卷以在多环境间复用工具链，并在 `@moonweaveai/cantilune-experimental-bench` 的 `suites` 中列出 `@moonweaveai/cantilune-experimental-pack-science/suite` 来运行评测。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| 原子能力、MCP 服务器与验证器接线 | `cordis.patch.yml` | 挂载 `evidence`、`verify`（Lean 4 / Z3 / SymPy）、`pack-science` 与 `science-connectors` stdio MCP 客户端 |
| 系统工具与 `/cache` 布局 | `image/Dockerfile` | `FROM ${PARENT_IMAGE}`，仅含 JVM、OSMesa/GL、HDF5/GSL/GMP、Graphviz 及 `/cache/{pixi,uv,elan,lake,mathlib,nextflow,r-libs}` |
| 科学语言工具链 | `pixi.toml` | 声明 RDKit、Biopython、Scanpy、Bioconductor（R）、Nextflow、Lean 4（`elan` + Mathlib 缓存）、SymPy、Z3、MuJoCo；引用 MinerU、Docling 与 GROBID 文档解析镜像 |
| 只读科学连接器与 MCP 服务器 | `src/connectors.ts`、`src/mcp.ts`（`./mcp`、`./mcp-server`） | NCBI Entrez、UniProt、RCSB PDB、AlphaFold DB、ChEMBL、Reactome、ClinicalTrials.gov 与 Galaxy，带 SHA-256 证据描述符与礼貌限速 |
| 验证器与缓存复用检查 | `src/verifiers.ts` | 在 `ctx.verifiers` 注册 `science-hash`，提供 Lean 4 / Z3 / SymPy 的 `formal` 工件构造器及 `inspectSharedCacheReuse` |
| 内置 Agent 技能 | `skills/*/SKILL.md` | `bioinformatics-sequence-structure`、`cheminformatics-rdkit`、`formal-proof-lean-z3`、`scientific-literature-extraction` |
| 角色与职责模板 | `src/templates.ts` | 兼容 `@moonweaveai/cantilune-experimental-resident` 的四个科学角色模板与四个常驻职责模板 |
| 评测套件 | `eval/manifest.json`、`eval/tasks.json`、`src/suite.ts` | 覆盖 ScienceAgentBench、SciAgentArena、SCI-AGENT-EXAM、Lean 4 证明与 `/cache` 复用的确定性夹具 |

### 最新评测结果

确定性夹具套件（`pack-science` v1，共 8 项任务，覆盖 ScienceAgentBench、SciAgentArena、SCI-AGENT-EXAM、Lean 4 证明检查与 `/cache` 复用；阈值 `minPassRate: 0.85`、`maxCostUsd: 2`，估算成本 `1.20 USD`）。无密钥单元测试与评分器校验已在本地通过；在线模型基线尚未记录。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`resolveScienceConfig` 校验全部部署参数（联系邮箱、礼貌 `User-Agent`、NCBI `tool`、各连接器基地址与限速间隔、超时、字节上限、重试退避范围、可选 Galaxy API 密钥、`cacheRoot` 及文档解析服务器引用），对未知键或非法范围立即报错。`ScienceHttpClient` 强制仅允许 `GET` 请求、按连接器礼貌限速、流式限制响应字节并在 `429`/`503` 时执行有界重试。各连接器计算规范 SHA-256 摘要（FASTA/UniProt 序列用 `hashSequence`，mmCIF/PDB 坐标与规范 SMILES 用 `hashStructure`，Galaxy 数据集用 `selectContentHash`），并输出已剥离敏感查询参数的 `ScienceEvidenceSource` 描述符，可直接传入 `ctx.evidence.addSource()`。`createScienceMcpServer` 与 `startScienceMcpServer` 通过 MCP stdio 提供全部 19 个只读连接器工具，由 `DSH_SCIENCE_MCP_CONFIG` 配置。`eval/manifest.json` 与 `src/suite.ts` 结合 `loadPackSuite` 和 `gradeScienceTask` 对五类夹具任务执行确定性评分。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包的布局与扩展方式。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值和成本上限。
- [证据子系统](../evidence/README.zh.md)：主张账本、内容寻址来源与导出。
- [验证子系统](../verify/README.zh.md)：`formal`（Lean 4、Z3、SymPy）、`data` 与自定义验证器。

<a id="model-experience"></a>
## 模型体验

### science 包

#### 模型看到什么

通过 `cordis.patch.yml` 挂载后，模型会获得四项内置 Agent 技能（`bioinformatics-sequence-structure`、`cheminformatics-rdkit`、`formal-proof-lean-z3`、`scientific-literature-extraction`）、`science-hash` 验证器以及 `verify` 内置验证器；在配置 `DSH_SCIENCE_MCP_CONFIG` 后，还会看到 19 个标注为只读且附带不可信第三方文本提示的 `science_*` MCP 工具。

#### Token 影响

挂载 `ctx.skills` 时四项技能摘要会进入技能目录；启用 `science-connectors` MCP 服务器会向会话工具目录增加 19 个精简只读工具模式。

#### KV 缓存影响

本包不追加逐轮系统提示词，也不修改先前的会话消息，因此已有的提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **镜像固定值是占位。** `eval/manifest.json` 在镜像构建并记录摘要前使用全零摘要引用 `cantilune/pack-science`。
- **尚未提交 `pixi.lock`。** 在发布固定生产环境前需在目标 Linux 镜像构建器中运行 `pixi lock`。
- **实验仪器不在范围内。** 所有连接器均为只读公共数据库或 Galaxy 元数据查询，刻意排除物理实验设备控制。
- **在线模型评测待补录。** 确定性夹具评分器与无密钥连接器/验证器/缓存测试已在本地通过，在线基准活动结果待模型评测阶段补充。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

文档解析服务器（MinerU、Docling、GROBID）位于 `packages/experimental/environment-images/images` 下，在 `pixi.toml` 中以引用方式声明而非重复打包。

</details>
