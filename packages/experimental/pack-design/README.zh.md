---
description: "领域包 design：Penpot MCP 接线、media/render/look 原子能力、W3C DTCG 设计令牌与 WCAG/APCA 对比度工具、SVG 资源检查、Agent Skills、角色与职责模板以及设计评分表评测套件。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-design

[English](README.md) | 中文

## 概述

领域包 design。本包打包了配置补丁（`cordis.patch.yml`）、包含 Inkscape CLI、字体与无头浏览器系统库的容器镜像层（`image/Dockerfile`）、`pixi.toml` 工具链清单、面向 W3C DTCG 设计令牌、WCAG 2.1 / APCA 对比度校验与 SVG 资源卫生检查的三个只读模型工具、五个内置 Agent Skills、角色与职责章程模板，以及由 `bench` 运行的无密钥确定性评测套件。当 `ctx.autonomy` 已挂载时，向共享 Penpot 或 Figma 设计文件发布的操作会归类为敏感的 `publish` 动作类别。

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

适用于创作视觉品牌图集、W3C DTCG 设计令牌体系、无障碍配色方案、经 `render` 与 `look` 视觉审查的 HTML 原型、SVG 图标集或排版幻灯片与文档的智能体。把 `cordis.patch.yml` 加入智能体配置即可接入 `@moonweaveai/cantilune-experimental-pack-design`、`@moonweaveai/cantilune-experimental-media`、`@moonweaveai/cantilune-experimental-render` 与可自托管的 Penpot MCP 客户端；Figma MCP 默认保持 `disabled: true`，直到所有者确认 Dev 席位（D10）。在 `@moonweaveai/cantilune-experimental-bench` 的 `suites` 中列出 `@moonweaveai/cantilune-experimental-pack-design/suite` 即可度量本包。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| DTCG 令牌解析、校验、别名展开与 CSS/JSON 导出 | `src/tokens.ts`、`design_tokens_validate` | 支持 W3C DTCG `$value`/`$type`、分组继承、环路检测与 CSS/JSON 导出 |
| WCAG 2.1 与 APCA 色彩对比度检查器 | `src/contrast.ts`、`design_contrast_check` | 覆盖常规文本、大号文本与 UI 组件的 AA/AAA 对比度与 APCA Lc |
| SVG 与 SVGO 资源卫生检查器 | `src/svg.ts`、`design_svg_check` | 检查 `viewBox`、尺寸比例、元素上限、安全卫生、编辑器元数据与 `currentColor` |
| 自治动作分类 | `src/index.ts` | 共享 Penpot/Figma 发布归类为敏感 `publish`；校验工具归类为 `read` |
| 内置 Agent Skills（5 项） | `skills/*/SKILL.md` | 品牌一致图集、需求生成令牌、HTML 原型截图评审、SVG 图标集、幻灯片与文档设计 |
| 角色与职责模板 | `src/templates.ts` | `product-designer`、`design-systems-steward`；令牌审计、视觉 QA 与资源巡检职责 |
| 原子能力与 MCP 服务器 | `cordis.patch.yml` | `media`、`render`/`look`、`pack-design`、Penpot MCP（可自托管）；Figma MCP 默认禁用 |
| 系统工具与工具链 | `image/Dockerfile`、`pixi.toml` | Inkscape CLI、librsvg、字体、Playwright/Chromium 依赖库与 Node/Python 工具任务 |
| 评测套件与评分表 | `eval/`、`src/rubric.ts`、`src/suite.ts` | 5 个确定性任务、4 维度带锚点评分表、无密钥 DTCG/WCAG/SVG 评分器 |

### 配置

`Config` 字段控制令牌字节数、嵌套深度、别名跳数与总数上限（`maxTokenJsonBytes`、`maxTokenDepth`、`maxAliasDepth`、`maxTokens`）、CSS 自定义属性前缀（`cssVariablePrefix`）、默认 WCAG 等级（`defaultWcagLevel`）、APCA Lc 下限（`minApcaBodyLc`、`minApcaLargeLc`）、SVG 大小与元素上限（`maxSvgBytes`、`maxSvgElements`）、发布工具正则（`publishToolPatterns`）以及 Figma Dev 席位开关（`enableFigmaMcp`，默认 `false`）。非法配置会在任何注册之前以 `PACK_DESIGN_CONFIG` 失败。

### 评测与最新结果

`eval/rubric.json` 定义四个带权重的维度（`token-validity`、`contrast-accessibility`、`svg-craft`、`visual-hierarchy-spec`），每个维度包含 1/3/5 分具体人工校准锚点示例。`eval/tasks.json` 声明五个任务，涵盖品牌 DTCG 令牌、WCAG AAA 深色配色、24x24 `currentColor` SVG 图标集、HTML 原型评审与投影安全幻灯片令牌。`src/suite.ts` 无需模型密钥，通过 `validateDtcgTokens`、`checkContrastBatch`、`checkSvgAsset` 与锚点分节检查确定性评分，阈值为 `thresholds.minPassRate: 0.8` 与 `thresholds.maxCostUsd: 1.5`。目前尚未记录线上模型跑分；单元测试已验证套件加载、评分锚点与确定性评分器。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`src/tokens.ts` 分两阶段校验 W3C DTCG 令牌树：先按分组继承 `$type` 收集叶子令牌并执行深度与数量上限检查，再以环路检测和顺序无关的跳数统计解析 `{a.b.c}` 别名，随后执行按类型值校验并确定性导出 CSS 与 JSON。`src/contrast.ts` 解析十六进制、`rgb()`/`rgba()`、`hsl()`/`hsla()` 与 DTCG sRGB 对象，对半透明前景做背景合成，并计算 WCAG 2.1 相对亮度对比度与 APCA-W3（0.0.98G-4g）带符号 `Lc`。`src/svg.ts` 检查根元素、`viewBox` 与宽高比、禁止的脚本/事件/外链模式、Inkscape/编辑器元数据以及可选的 `currentColor` 约束。`src/index.ts` 注册三个带 `read` 效应声明的工具，在 `ctx.autonomy` 上把发布工具调用归类为 `publish`，并在 `ctx.skills` 上挂载全部五个内置技能。`src/suite.ts` 同步读取 `eval/manifest.json` 导出默认 `PackSuite`（避免模块级 `await`），同时导出基于 `bench` 的异步 `loadDesignPackSuite`。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包的布局，以及如何扩展本脚手架。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值和成本上限。
- [渲染与视觉查看](../../experimental/render/README.zh.md)：把 HTML、SVG、图表与 PDF 页面渲染为图像用于视觉评审。
- [媒体生成](../../experimental/media/README.zh.md)：由提供方驱动的 `image_generate` 与 `image_edit` 工具。

<a id="model-experience"></a>
## 模型体验

### 设计校验工具

#### 模型看到什么

挂载后本包注册三个只读工具：`design_tokens_validate`、`design_contrast_check` 与 `design_svg_check`。每个工具返回紧凑的 JSON 诊断，包含具体路径、对比度数值、APCA Lc 值以及可选的 CSS 或扁平 JSON 令牌导出。

#### Token 影响

三个工具的模式定义合计向工具块增加约 520 个 token。除非显式请求大段 CSS 或 JSON 令牌导出，否则工具输出保持精简。

#### KV 缓存影响

工具在插件加载时一次性加入工具块，已有提示前缀仍可复用。每次工具结果仅追加到会话历史，不改动先前消息。

### 内置 Agent Skills

#### 模型看到什么

当 `ctx.skills` 已挂载时，技能目录列出五项技能：`design-brand-image-sets`、`design-tokens-from-brief`、`design-html-prototype-critique`、`design-svg-icon-set` 与 `design-slides-and-docs`。完整正文仅在调用时按需加载。

#### Token 影响

五条目录摘要合计增加约 240 个 token；各技能正文（每项约 350–450 个 token）仅在加载后计入上下文。

#### KV 缓存影响

目录条目在挂载时注册一次，已加载技能追加到会话历史，不使先前前缀失效。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **镜像固定值是占位。** `eval/manifest.json` 引用 `cantilune/pack-design`，其摘要为全零，直到容器镜像构建并记录摘要。
- **没有 `pixi.lock`。** 发布环境镜像前需针对 conda-forge 运行 `pixi lock`。
- **Figma MCP 默认禁用。** 启用 Figma 需要所有者显式确认 Dev 席位（D10）并配置凭据；Penpot 为默认可自托管 MCP 目标。
- **对比度计算支持 sRGB 输入。** 非 sRGB 的 DTCG 色彩空间（`oklch`、`display-p3`）可通过结构校验，但进行 WCAG 2.1 / APCA 对比度评估时需提供 sRGB 或 `hex` 回退值。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
