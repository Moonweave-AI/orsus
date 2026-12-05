---
description: "领域包 life：带有对账单和收据解析器与心跳检查的账单与订阅账本、停在购物车的商务暂存，以及向所有者的结账交接。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-pack-life

[English](README.md) | 中文

## 概述

领域包 life。该插件在常驻智能体所在的空间中维护“账单与订阅”数据库，用收据、发票和对账单填充它，并通过心跳报告续费、涨价、重复扣款、即将转为付费的试用和到期日。它还让执行购物的智能体停留在商店的购物车一侧：点击完成购买或具有约束力的确认的控件会在工具管线中被拒绝，`commerce_checkout` 把购物车交给所有者。该包从不转移资金。适用于关注家庭账单、并为所有者准备购买或取消以便其自行完成的常驻智能体。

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

适用于跟踪账单和订阅并准备购买的常驻智能体。在其 Host 同时挂载 `tools`、`residents` 以及带知识插件的工作空间域的智能体配置中挂载 `@moonweaveai/dsh-experimental-pack-life`。`heartbeat`、`autonomy` 和技能加载器是可选的：挂载后各自添加对应部分。在 `@moonweaveai/dsh-experimental-bench` 的 `suites` 中列出 `@moonweaveai/dsh-experimental-pack-life/suite` 来度量该包。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| 账本服务 `ctx.billsLedger` | `src/ledger/` | 银行和信用卡 CSV、支付宝和微信支付导出、对账单文本、收据和发票文本；PDF 需要已注册的文本提取器 |
| 心跳检查 | `src/ledger/checks.ts` | `check` 议程上的续费、涨价、重复扣款、即将转为付费的试用、到期日 |
| 商务守卫 `ctx.commerceGuard` | `src/commerce/guard.ts` | 工具管线中的 `purchase-confirm` 拒绝与停在购物车 |
| 模型工具 | `src/ledger/tools.ts`、`src/commerce/checkout.ts` | `ledger_import`、`ledger_review`、`commerce_checkout` |
| 自主性类别 | `src/index.ts` | 暂存为 `commerce-stage`，购买控件为 `purchase-confirm`（永不允许） |
| 技能 | `skills/commerce-staging` | 暂存流程 |
| 原子能力、MCP 服务器、预设 | `cordis.patch.yml` | 暂无 |
| 系统工具 | `image/Dockerfile` | 暂无 |
| 评测 | `eval/` | 一个占位任务 |

### 配置

`Config` 字段可更改数据库标题、默认币种和时区、导入限制、五项检查的窗口、点击工具模式、描述控件的参数名、额外的最终购买模式、一键购买商家主机，以及一次交接最多列出的购物车行数。每个字段在加载时验证；错误值会让插件在注册任何内容之前以 `PACK_LIFE_CONFIG` 停止。[生成的配置目录](../../../docs/config-catalog.zh.md)列出这些字段和默认值。

### 最新评测结果

暂无记录；评测集只有一个占位任务。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

账本每笔支出存储一个数据库行。行 id 是日期、商家、金额、币种和出现次数计数的哈希，因此导入是幂等的。金额为整数最小单位。解析器是文本的纯函数；`SpaceLedgerStore` 是唯一接触空间的代码，通过 `createDoc`、`saveDbViews`、`importDbCsv` 和 `updateDbRow` 进行，并串行化其写入。检查读取这些行并返回发现，发现的键包含其所涉及的日期，因此心跳议程和 `ledger_review` 共用一份列表，已确认的发现在日期变化之前保持安静。议程项携带引用 `ledger:<entry>:<key>`。

商务守卫注册在 `tools/pre-execute` 上，根据标签文本（经 NFKC 规范化，因此全角字母和零宽字符无法隐藏短语）、页面路径和表单动作对点击分类。浏览器提供者注册的探针从实时页面读取相同的事实。不存在已存储银行卡的保证来自浏览器配置文件策略；当该策略不再禁用银行卡和地址的自动填充以及支付方式查询时，插件拒绝加载。[账单账本与商务暂存](../../../docs/subsystems/life.zh.md)描述了这些行为。

`eval/manifest.json` 声明套件 id、版本、镜像、setup 脚本、预设、任务文件、阈值和单个任务的成本上限。`src/suite.ts` 用 `loadPackSuite` 加载它，并按答案完全匹配评分。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [账单账本与商务暂存](../../../docs/subsystems/life.zh.md)：导入、检查、守卫和交接。
- [常驻智能体心跳](../../../docs/subsystems/heartbeat.zh.md)：账本通过其报告的议程类别。
- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包的布局，以及如何扩展本脚手架。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值和成本上限。

<a id="model-experience"></a>
## 模型体验

### 账本工具 schema

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaidsh-experimental-pack-life)定义了 `ledger_import` 和 `ledger_review`。`ledger_import` 接收文档 `text`、可选的 `format`（默认 `auto`）和可选的 `currency`，返回 `{ format, imported, duplicates, skipped, problems }`，其中问题行最多十条。`ledger_review` 在 `action: list` 时以 `{ ref, check, summary, dueAt }` 返回未处理的发现；`action: acknowledge` 带 `ref` 时把一条标为已处理并返回 `acknowledged`。发现中的商家名称和描述来自导入的文档，属于不可信文本。失败时显示固定消息，例如支持的格式名称或账本数据库无法写入，绝不显示空间的错误文本。

#### Token 影响

两条描述为工具块增加约 450 个 token。导入结果是一行简短的 JSON；查看结果随未处理发现的数量增长，上限为 `maxAgendaItems`。

#### KV 缓存影响

这些工具在插件加载时加入工具块，因此挂载该包会让前缀变化一次。每个结果追加到会话，已有消息保持不变。

### 结账交接 schema

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#moonweaveaidsh-experimental-pack-life)定义了 `commerce_checkout`，它接收商家、商品、带单价的每个购物车行、折扣、页面显示的总额、币种、购物车 URL、`oneClick` 标志和可选的截图 data URI。调用会请求所有者批准，批准文本列出这些事实并说明智能体不会付款。拒绝时返回通常的拒绝错误。批准后结果为 `{ status: "handed-off", merchant, total, currency, oneClickMerchant, next }`，其中 `next` 告诉模型停止处理这次购买。守卫拒绝的点击返回 `Not allowed (purchase-confirm): ...`，并指示停在购物车并调用 `commerce_checkout`；在标记为一键购买的商家上，结账点击会返回该商家只处理到购物车。

#### Token 影响

该描述为工具块增加约 220 个 token。结果是一行简短的 JSON，拒绝消息是两句话。

#### KV 缓存影响

该工具在插件加载时加入工具块。每个结果追加到会话，已有消息保持不变。

### 商务暂存技能

#### 模型看到什么

挂载技能加载器后，技能 `commerce-staging` 连同其描述出现在技能列表中。加载它会加入比较商品、填充购物车、停在购物车或取消确认页、绝不输入支付信息并调用 `commerce_checkout` 的流程。

#### Token 影响

列表行约 50 个 token；加载后的正文约 450 个 token，仅在模型加载该技能后计入。

#### KV 缓存影响

技能列表条目在插件加载时让技能列表变化一次。加载的技能追加到会话，已有消息保持不变。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **点击屏障是尽力而为。** 没有注册控件探针时，守卫根据调用参数中的描述对点击分类，而该描述由模型书写。基于探针的路径和不保存支付方式的配置文件策略才是保证；挂载浏览器提供者的 Host 应注册探针。
- **批准卡片只有在调用携带截图时才显示截图。** `commerce_checkout` 在 `screenshot` 中接受图像 data URI；没有以文本形式持有图像的模型不会发送，卡片随后只显示事实而没有图片。
- **重复检测找出同一商家被扣款两次。** 它找不到两个做同一件事的服务。
- **导入接收文本。** 仓库中没有返回 PDF 文本的服务，因此该包没有 PDF 读取器。拥有该服务的 Host 用 `registerDocumentText` 注册它；否则由模型用自己的工具读取 PDF，并把文本作为 `statement-text` 传给 `ledger_import`。
- **退款和收入会被跳过。** 只有支出进入账本，因此退款不会抵消它所冲销的扣款。
- **脚手架中仍有占位内容。** 补丁、镜像、`pixi` 清单和评测任务是占位；在镜像构建之前，`eval/manifest.json` 引用 `cantilune/pack-life`，其摘要为全零。
- **没有 `pixi.lock`。** 添加依赖后运行 `pixi lock`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
