---
description: "建造领域包（施工、CAD、BIM）：STEP/IFC-SPF 解析与无损编辑器、可配置的建筑合规检查器、带 evolve 钩子的代码 CAD 尺寸检查器、专业签章安全闸门、内置技能与无密钥评测套件。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-pack-build

[English](README.md) | 中文

## 概述

建造领域包（施工、CAD、BIM）。本插件提供 `ctx.buildPack`，包含 ISO 10303-21（STEP / IFC-SPF）解析器、查询引擎、无损属性与字段编辑器以及模式与引用完整性验证器；可配置的基于规则的建筑合规检查器（疏散门最小净宽、走廊净宽、层高净空与防火等级完整性）；配套 `ctx.evolve` 参数搜索钩子的代码 CAD 零件尺寸与约束检查器；无条件拒绝 `stamp-design` 与 `professional-seal` 请求的安全闸门；三个角色模板（`cad-engineer`、`bim-coordinator`、`structural-analyst`）、三个职责模板与五个内置 Agent Skills。适用于编写参数化代码 CAD 零件、审计或编辑 IFC 建筑模型、开展初步规范合规筛查以及执行早期有限元分析的智能体。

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

适用于从事参数化代码 CAD（CadQuery、build123d、OpenSCAD、无头 FreeCAD）、BIM/IFC 建模（IfcOpenShell）、CAD 视图渲染审查（`render` 与 `look`）、参数搜索（`evolve`）或初步有限元分析（CalculiX、gmsh、轻量 FEniCS）的智能体。把 `cordis.patch.yml` 加入智能体配置，即可挂载 `@moonweaveai/dsh-experimental-evidence`、`@moonweaveai/dsh-experimental-render`、`@moonweaveai/dsh-experimental-evolve` 与 `@moonweaveai/dsh-experimental-pack-build`。可选服务（`skills`、`residents`、`autonomy`）在挂载时自动接入。把 `@moonweaveai/dsh-experimental-pack-build/suite` 列入 `@moonweaveai/dsh-experimental-bench` 的 `suites` 即可运行评测集。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| 建造服务 `ctx.buildPack` | `src/service.ts` | IFC 解析/查询/编辑/验证、合规筛查、CAD 尺寸检查、`ctx.evolve` 钩子、安全闸门与模板目录 |
| IFC-SPF 引擎 | `src/ifc/` | ISO 10303-21 词法与语法解析（`IFC2X3`、`IFC4`、`IFC4X3`）、属性集解析、无损编辑与 `#ref`/参数个数验证 |
| 建筑合规检查器 | `src/compliance/checker.ts` | 疏散门净宽、走廊净宽、净高与防火等级完整性检查，支持 `IFCSIUNIT` 单位换算与非认证免责声明 |
| 代码 CAD 检查器与 `evolve` 钩子 | `src/cad/` | 包围盒、壁厚、孔边距、孔间距、体积/质量公差、自定义约束、候选评分器与 MAP-Elites `EvolveRunRequest` 构造器 |
| 安全闸门 | `src/safety/guard.ts` | 在 API 层和 `tools/pre-execute` 阶段以 `BUILD_PROFESSIONAL_SEAL_REFUSED` 拒绝 `stamp-design` 与 `professional-seal` 请求 |
| 模型工具 | `src/tools.ts` | `build_ifc_query`、`build_check_compliance`、`build_check_dimensions` |
| 角色与职责模板 | `src/templates/` | `cad-engineer`、`bim-coordinator`、`structural-analyst`；`ifc-model-audit`、`cad-tolerance-check`、`fea-preliminary-screen` |
| 内置技能 | `skills/` | `code-cad-from-spec`、`ifc-query-and-edit`、`building-compliance-check`、`cad-rendered-views`、`simple-fea` |
| 配置补丁 | `cordis.patch.yml` | 插入 `evidence`、`render`、`evolve` 与 `pack-build` |
| 环境镜像与工具链 | `image/Dockerfile`、`pixi.toml` | 无头 FreeCAD、OpenSCAD、无头 Blender、CalculiX、gmsh；CadQuery、build123d、IfcOpenShell、Open3D、轻量 FEniCS、numpy、scipy |
| 评测套件 | `eval/`、`src/suite.ts` | 同步清单加载器（零顶层 `await`）与无密钥确定性评分器，覆盖六个 BIM-Edit/BIBIMBAP、模式、CAD 与安全任务 |

### 配置

所有上限与阈值均为可在 `cordis.yml` 中修改的已校验 `Config` 字段：IFC 体积上限（`maxIfcChars`、`maxIfcEntities`、`maxQueryResults`）、建筑合规阈值（`minEgressDoorClearWidthMm`、`minCorridorClearWidthMm`、`minCeilingHeightMm`、`requireFireRating`、`fireRatedWallKeywords`）、CAD 默认公差（`defaultLengthToleranceMm`、`minWallThicknessMm`、`minHoleEdgeClearanceMm`、`minHoleSpacingMm`、`defaultMassTolerancePercent`）、`extraSealRefusalPatterns` 与 `timeZone`。非法配置或未知键会在注册任何内容前以 `PACK_BUILD_CONFIG` 显式失败。

### 最新评测结果

无密钥评测套件（`eval/manifest.json`、`eval/tasks.json`、`src/suite.ts`）定义了六个任务，覆盖 BIM-Edit 疏散门加宽、BIBIMBAP 风格的防火等级写入、IFC 断链 `#ref` 模式验证、IFC 空间查询、CAD 安装支架公差检查以及 PE 签章拒绝，阈值为 `minPassRate: 0.85` 与 `maxCostUsd: 2`。全部六个评分分支已在本地确定性单元测试中通过；针对已发布镜像摘要的实时模型基线尚未记录。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`src/ifc/parser.ts` 实现了 ISO 10303-21 词法分析器与递归下降解析器，并为每条 `DATA` 实体保留精确的 UTF-16 语句偏移量。`src/ifc/edit.ts` 利用这些偏移量只改写目标实体，或在 `ENDSEC;` 前以确定性 IFC GlobalId 追加新的 `IFCPROPERTYSINGLEVALUE`、`IFCPROPERTYSET` 与 `IFCRELDEFINESBYPROPERTIES` 实例，随后重新解析并验证输出文本，保证未触及的实体逐字不变且 `#ref` 完整有效。

`src/compliance/checker.ts` 从 `IFCSIUNIT` 解析文档长度单位（`mm`、`cm`、`m`），按配置的毫米阈值检查疏散门、走廊空间、净高与防火构件，并在每份报告中附带 `ADVISORY_DISCLAIMER`。`src/cad/checker.ts` 先通过 `resolveCadPartSpec` 显式解析单位与默认公差，再检查包围盒、壁厚、推导孔边距、孔间筋宽、体积/质量公差与自定义规则；`src/cad/evolve-hook.ts` 构造带有 CAD MAP-Elites `FeatureExtractor` 的 `EvolveRunRequest`。

`src/safety/guard.ts` 对动作名、工具名和参数值做 NFKC 规范化并移除零宽字符，在 `ctx.buildPack` 方法与 `tools/pre-execute` 管线中均以 `BUILD_PROFESSIONAL_SEAL_REFUSED` 拒绝 `stamp-design`、`professional-seal` 以及 PE/建筑师认证请求。`src/suite.ts` 使用 `readFileSync` 同步读取 `eval/manifest.json`（零顶层 `await`），并在无需实时 API 密钥的前提下确定性评分全部六个评测任务。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包的布局与扩展流程。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值与成本上限。

<a id="model-experience"></a>
## 模型体验

### 建造工具模式

#### 模型看到什么

挂载 `@moonweaveai/dsh-experimental-pack-build` 会注册 `build_ifc_query`（对 IFC-SPF 文本执行 `query`、`validate`、`edit`）、`build_check_compliance`（带可选毫米阈值覆盖的参考性建筑合规筛查）和 `build_check_dimensions`（代码 CAD 几何与公差校验）。任何企图对真实工程或建筑设计盖章或认证的工具调用都会被 `tools/pre-execute` 安全闸门拦截并返回明确拒绝说明。

#### Token 影响

三个工具模式会向工具区块增加约 900 个 token。查询与合规输出随匹配实体与问题数量增长，并受 `maxQueryResults` 限制。

#### KV 缓存影响

工具与技能列表在插件加载时一次性注册，使后续提示词前缀保持可复用。每次工具结果作为常规轮次消息追加。

### 内置建造技能

#### 模型看到什么

当 `ctx.skills` 挂载时，技能索引会出现五个技能：`code-cad-from-spec`、`ifc-query-and-edit`、`building-compliance-check`、`cad-rendered-views` 与 `simple-fea`。各技能正文仅在调用时加载。

#### Token 影响

五条技能索引共增加约 250 个 token；每个技能正文仅在加载后增加约 250–350 个 token。

#### KV 缓存影响

技能注册仅在插件加载时发生一次；加载技能正文只做追加，不修改先前的会话消息。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **专业签章与认证不在支持范围内。** `pack-build` 无条件拒绝 `stamp-design` 与 `professional-seal` 请求；自动合规检查与有限元分析仅作参考性筛查，真实设计必须由持证注册工程师（PE）或注册建筑师（RA）签章确认。
- **镜像固定值是占位。** `eval/manifest.json` 引用 `cantilune/pack-build` 且摘要为全零，直到 `images/build.sh` 构建并发布该容器层。
- **没有 `pixi.lock`。** 在镜像构建流水线中针对 `pixi.toml` 运行 `pixi lock`，以基于 `/cache` 锁定 Python CAD/BIM/FEA 依赖。
- **聚焦 IFC-SPF 文本格式。** `build_ifc_query` 处理 ISO 10303-21 `.ifc` 文本文件；二进制 `.ifcZIP` 或 `.ifcXML` 需先在建造环境中通过 IfcOpenShell 解压或转换。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
