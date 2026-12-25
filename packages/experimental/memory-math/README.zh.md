---
description: "计算 Orsus Memory 的检索排名、证据覆盖度、时间得分及其他数值。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-memory-math

[English](README.md) | 中文

## 概述

记忆流水线使用此库为检索候选项排序，在令牌预算内选择证据，并为观察记录边界和时间范围评分。评分函数和带品牌标记的数值类型由包入口导出。包入口还导出 SQLite 与 PostgreSQL 两个存储引擎共用的文本分段、规范 JSON、Retain 来源回执和记录类型。

## 目录

- [检索](#retrieval)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="retrieval"></a>
## 检索

倒数排名融合接收各检索渠道的候选项排名。PageRank 使用调用方提供的授权关系图和重启权重。分段、归因、校准等函数见[包入口](src/index.ts)。

<a id="model-experience"></a>
## 模型体验

### 检索得分与证据选择

#### 模型看到的内容

记忆流水线使用 `reciprocalRankFusion` 等检索函数评分，随后选择并格式化证据。请求内容见流水线的[模型体验](../memory-pipeline/README.zh.md#model-experience)。

#### 令牌影响

流水线提供令牌预算，并计算格式化输入的令牌数。

#### KV 缓存影响

调用方负责格式化请求及决定缓存复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 调用方负责权限和来源检查，仅提供在查询快照下获准访问的候选项和关系边。

<a id="dev-note"></a>
### 开发备注

[检索内核](src/retrieval.ts)在各函数旁声明可接受的排名、概率和相似度范围。
