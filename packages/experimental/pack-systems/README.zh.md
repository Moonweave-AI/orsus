---
description: "领域包 systems（软件与分布式系统）：OpenTofu/Terraform JSON 计划审查器、OpenTelemetry 链路故障分析器、部署与推送安全分类器、内置工程技能、角色与职责模板以及确定性评测套件。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-systems

[English](README.md) | 中文

## 概述

领域包 systems 为软件与分布式系统智能体提供 OpenTofu/Terraform JSON 执行计划审查器、OpenTelemetry OTLP JSON 链路故障分析器、接入 `ctx.autonomy` 并把 `apply`、`deploy` 与 `push` 命令划入需人工审批的敏感动作类（`deploy` 与 `publish`）的安全分类器、四项内置 Agent Skills、角色与职责模板、环境镜像配方（`OpenTofu`、`kubectl`、`kind`、`Helm`、`OpenTelemetry Collector`、`Grafana`）、`pixi.toml` 工具链清单以及确定性无密钥评测套件。适用于需要编写带图架构设计文档、审查 IaC 执行计划、在本地 `kind` 集群验证配置或基于链路追踪诊断分布式系统故障的智能体。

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

适用于软件与分布式系统工程智能体。在智能体配置中应用 `cordis.patch.yml`（或直接挂载 `@moonweaveai/cantilune-experimental-pack-systems`）；`ctx.systemsPack` 会无条件挂载，并在 `ctx.tools`、`ctx.autonomy`、`ctx.skills` 与 `ctx.evidence` 存在时自动完成接入。在 `@moonweaveai/cantilune-experimental-bench` 的 `suites` 配置中列出 `@moonweaveai/cantilune-experimental-pack-systems/suite` 即可运行评测套件。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| 服务 `ctx.systemsPack` | `src/service.ts` | IaC 计划审查、OTel 链路故障分析、安全动作分类、角色/职责模板及可选 `ctx.evidence` 写入 |
| IaC 计划审查器 | `src/iac/analyzer.ts` | 解析 OpenTofu/Terraform JSON 计划；标记破坏性重建、删除、`0.0.0.0/0` 与 `::/0` 宽泛入站规则、IAM/RBAC 通配符、缺失加密与缺失必需标签并生成证据声明草稿 |
| OTel 链路故障分析器 | `src/traces/analyzer.ts` | 解析 OTLP JSON 链路导出；检测延迟异常、错误级联、重试风暴与根因失败叶子 Span 并输出影响面与证据声明草稿 |
| 自治安全分类器 | `src/safety/classifier.ts` | 将 `terraform`/`tofu apply`、`kubectl apply`、`helm upgrade`/`install` 归类为敏感类 `deploy`，将 `git push`、`docker push`、`helm push` 归类为敏感类 `publish` |
| 模型工具 | `src/tools.ts` | `systems_review_iac_plan`、`systems_analyze_traces` |
| 内置技能 | `skills/` | `architecture-design-doc`、`iac-plan-review`、`kind-cluster-bringup`、`trace-incident-analysis` |
| 角色与职责模板 | `src/templates/roles.ts` | `systems-architect`、`site-reliability-engineer`；四项可直接物化为章程职责的模板 |
| 配置补丁 | `cordis.patch.yml` | 挂载 `@moonweaveai/cantilune-experimental-pack-systems` |
| 系统工具镜像 | `image/Dockerfile` | 基于 `FROM ${PARENT_IMAGE}` 安装 OpenTofu（`tofu`/`terraform`）、`kubectl`、`kind`、`Helm`、`otelcol-contrib` 与 `Grafana` |
| 语言工具链 | `pixi.toml` | Python 3.12、PyYAML、JSON Schema、pytest、OpenTelemetry Python SDK、Prometheus client |
| 评测套件 | `eval/`、`src/suite.ts` | 六项确定性无密钥夹具任务，覆盖 SWE-bench Verified 风格补丁检查、IaC 计划正确性检查与 OTel 链路故障分诊 |

### 配置

每项分析器上限、必需标签、敏感资源类型列表、延迟/重试/级联阈值以及命令正则列表均为经过校验的 `Config` 字段，经由 `resolveConfig` 解析。无效上限、越界端口、空字符串或非法正则表达式会在加载阶段以 `PackSystemsError`（`PACK_SYSTEMS_CONFIG`）立即失败，不会进行任何注册。

### 最新评测结果

确定性无密钥套件（`pack-systems`，版本 `1`）包含 6 项夹具任务：2 项 SWE-bench Verified 风格统一 diff 补丁检查（`swe-retry-backoff-jitter`、`swe-leader-lease-expiry`）、3 项 OpenTofu/Terraform IaC 计划正确性检查（`iac-insecure-sg-and-iam`、`iac-destructive-rds-replace`、`iac-compliant-vpc-plan`）以及 1 项 OTel 链路故障分析检查（`trace-checkout-cascade-retry-storm`）。单元测试中确定性评分器已通过全部 6/6 夹具（`minPassRate: 1`、`maxCostUsd: 2`、`costPerTaskUsd: 0.1`）；尚未记录实模型 `ctx.bench` 运行结果。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`reviewIacPlan` 在输入边界使用 Zod 校验 OpenTofu/Terraform JSON 执行计划，强制执行 `maxPlanBytes` 与 `maxPlanResources` 上限，检查 `resource_changes` 中的破坏性重建与删除、AWS/GCP/Azure 宽泛入站规则、IAM 与 Kubernetes RBAC 通配符、缺失加密（支持识别同计划中的 `aws_s3_bucket_server_side_encryption_configuration` 配套资源）及缺失必需标签，并按严重级别排序输出发现项与关联 SHA-256 哈希的证据声明草稿。

`analyzeTraces` 校验 OTLP/JSON 导出（兼容 camelCase 与 snake_case 字段及字符串或数值纳秒时间戳），按 trace 构建父子调用树，通过合并子区间计算精确自身耗时，检测基于操作中位数与绝对阈值的延迟异常，自失败叶子 Span 向上回溯以定位根因与错误级联路径，并以滑动时间窗识别同级重试风暴。

`classifySystemsCall` 在 `ctx.autonomy` 挂载时注册，将敏感的 `apply`/`deploy` 工具及 shell 命令映射到第二阶段敏感类 `deploy`，将 `push` 操作映射到 `publish`，同时放行只读检查与本地 `kind` 集群拉起交由后续分类器处理。

`src/suite.ts` 同步加载 `eval/manifest.json`（无模块顶层 `await`），并通过 `gradeSystemsTask` 结合内存严格统一 diff 应用器及与 `reviewIacPlan`、`analyzeTraces` 基准结果的比对进行确定性评分。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包的布局以及如何扩展脚手架。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值与成本上限。

<a id="model-experience"></a>
## 模型体验

### 系统分析工具

#### 模型看到什么

挂载 `ctx.tools` 后，本包注册 `systems_review_iac_plan` 与 `systems_analyze_traces`。`systems_review_iac_plan` 接收 `planJson`、可选 `sourceLocator` 与可选 `recordEvidence`，返回包含 `planHash`、`passed`、各级计数、受限 `findings[]` 与 `recordedClaimIds` 的 JSON 摘要。`systems_analyze_traces` 接收 `traceJson`、可选 `sourceLocator` 与可选 `recordEvidence`，返回 Span/Trace 计数、`services`、异常/级联/重试风暴计数、按影响面排序的 `rootCauses[]`、受限 `findings[]` 与 `recordedClaimIds`。

#### Token 影响

两个工具的 schema 为工具区块增加约 360 个 token。每次调用返回一份受 `maxFindings` 约束的结构化 JSON 结果。

#### KV 缓存影响

两个工具在插件加载时一次性加入工具区块。工具结果仅追加到会话日志中，不修改历史消息，既有提示前缀可继续复用。

### 内置系统工程技能

#### 模型看到什么

挂载 `ctx.skills` 后，技能索引中会出现四项技能：`architecture-design-doc`、`iac-plan-review`、`kind-cluster-bringup` 与 `trace-incident-analysis`。加载技能后会把对应的操作清单与安全边界注入对话。

#### Token 影响

四条索引项为技能列表增加约 180 个 token；每项技能正文（约 300 至 450 个 token）仅在模型主动加载后计入上下文。

#### KV 缓存影响

技能索引仅在插件加载时变更一次。加载后的技能正文作为常规工具输出追加，不会使既有提示前缀失效。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **镜像固定值是占位。** 在 `images/build.sh` 构建并发布镜像摘要之前，`eval/manifest.json` 中的 `cantilune/pack-systems` 使用全零摘要占位。
- **尚未生成 `pixi.lock`。** 待镜像构建管线在 `/cache` 上解析目标 Linux 平台依赖后，需要运行 `pixi lock` 并提交 `pixi.lock`。
- **静态 IaC 与链路格式范围。** `reviewIacPlan` 分析物化后的 JSON 执行计划（`tofu show -json` / `terraform show -json`），不直接解析原始 HCL 模块或未展开的云厂商默认值；`analyzeTraces` 分析 OTLP/JSON 导出而非二进制 OTLP/protobuf 流。
- **当前仅覆盖无密钥夹具评测。** 内置评测套件已在本地验证确定性夹具评分；真实模型的 SWE-bench Verified 与 IaC 基线尚待通过 `ctx.bench` 记录。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
