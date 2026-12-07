---
kind: upgrade-guide
description: "公开组件 BrandWordmark 现在必须接收已本地化的 label 属性。"
---

# 为 `BrandWordmark` 提供名称

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-client-ui-primitives` 的 `BrandWordmark` 原先用图形绘制固定名称，现在显示必填 `label` 属性提供的本地化文本。内置侧栏会自动传入该属性。

## 迁移

1. 在每个直接渲染 `BrandWordmark` 的位置，通过 `label` 传入已本地化的产品名称。若显示官方名称，在提供翻译函数的 Client slot 中使用 `<BrandWordmark label={t('brand.officialWordmark')} />`。
2. 对 Client 运行类型检查，并确认字标显示预期名称。如果图标单独渲染，继续使用 `includeMark={false}`。
