---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-07-native-context-cost-and-provider-events

[English](2026-11-07-native-context-cost-and-provider-events.md) | 中文

## 概述

新增原生上下文与原生尝试归属、可选提供方费用、可忽略的页面与空间审计事件及 Cantilune 提供方事件标识符，同时保留已发布的 DeepSeek 标识符供读取。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-07-native-context-cost-and-provider-events
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-13-user-rpc-principal"
    after: "0cb42e87f2c8900f8cc8bd4f864ecab74e85d519c5fe32f679e8b828a3cf4ee4"
    decision: same-version
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "39aea4918333186466d0ef13e5e330d432c2e5f679709684037119207b9ec39a"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "b33384cad1bb37fde7462b897a6147555998e990aeff8240758b606bee2ba568"
    decision: same-version
  - root: "event:compaction/summary"
    previous: "2026-09-16-session-format-v4"
    after: "b2200ff436821da1fac464f76fa7e4b90dd3b4def5a5aa906562850dde0b1314"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-13-user-rpc-principal"
    after: "064f70985342c76dbe1688ecf3c42de2ab8e9e6a7a677f2bd07cc3f77f966f1a"
    decision: same-version
  - root: "event:page/used"
    previous: null
    after: "af6307498d64a36801903e10bc9a3a420f8e5fa867469c12f23b992e713708f4"
    decision: same-version
  - root: "event:session-log-cantilune/delivery-accepted"
    previous: null
    after: "85bc3e5fcae38d0446a33d13ab1703a0dadfe2d01e06b189800e21027321e98f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-13-user-rpc-principal"
    after: "0ec5a154c6a52141c6558f873e6f496f09bd71ccc9d2800dbde512aca55d23ef"
    decision: same-version
  - root: "event:space/context"
    previous: null
    after: "cdcdc7107c5af7d1dccce1e4249940e654a9ddb4d129865d5493859c7d8aab69"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-13-user-rpc-principal"
    after: "ae34b133c5876d09c73fa6863f5e185dc11b6023428140a51641fbf0a94326dc"
    decision: same-version
  - root: "event:web/cantilune-search-llm-request"
    previous: null
    after: "656edf989c581ae942c2d53eeec5264920c88808ff3fd9fe50dcbb5b49213492"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

当前读取方接受缺少 costUsd 的已有记录，并在 V0–V4 恢复过程中保留已发布的提供方标识符。两个历史提供方事件声明保持已确认的载荷 schema。当前写入方使用新的 Cantilune 标识符；仅当会话与格式代完全匹配时，两种交付标识符才折叠到同一水位。原生归属记录在未加载其生产插件时保留消息文本与元数据；不认识的归属种类不会授予执行或页面访问权限。可选 costUsd 不改变 token 计数或消息投影。page/used 与 space/context 生产方将审计事件标记为可忽略，因此不认识这些事件类型的读取方会保留并跳过它们。新的交付与搜索事件属于必需事件：不认识其判别标记的读取方会在世代恢复或修改前拒绝读取。安全拒绝允许保持会话格式 4，但不提供降级保证。拒绝测试通过当前存储实现模拟此前的已识别事件集合，并未执行较早发布的二进制文件。已提交的世代字节与已确认的历史 schema 均被保留。

<a id="verification"></a>
## 验证

直接使用单 worker Vitest：V0–V4 格式包、格式目录、新旧混合水位测试及 JSONL 必需事件拒绝测试共 45 个文件、1218 个测试通过。测试包含不加载生产插件的原生归属、保留可忽略审计行、可选小数费用、精确的当前交付归属、历史系统提示词生产方标识、新旧混合水位恢复，以及只读与读写打开遇到不支持的必需事件时世代字节不变。随后将摘要费用测试夹具收窄为类型化的可选 usage，其所属套件 5 个测试通过。历史语料归属检查 3 个用例通过；独立回放证据覆盖 19 个历史世代与 8 个无界面场景。最终夹具回执按 HEAD 验证 598 个受保护的已提交世代，并保留 20 个原有的新对应世代。

<a id="dev-note"></a>
## 开发备注

无。
