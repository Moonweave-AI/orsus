---
kind: upgrade-guide
description: "SHEIN F2 返回商品动态，取代关注店铺条目。"
---

# SHEIN F2 返回已关注店铺的商品

[English](guide.md) | 中文

## 变更

SHEIN F2 此前同时返回关注店铺条目和商品动态。现在返回经核验的 New Arrivals 和 All Discount 商品。无法读取动态时，可能返回读取失败，以前这种情况可能只返回店铺条目。

## 迁移

1. 如需查看关注的店铺，请打开 SHEIN 的 Following 页面。F2 调用方可从商品摘要中获取店铺名称。
2. 读取已连接的 F2 信息流，确认结果指向商品页面。
