---
kind: upgrade-guide
description: "CoinGecko F5 将 API 更新日志选择项替换为币种 ID 或 CoinGecko 资产网址。"
---

# CoinGecko F5 读取每日资产价格

[English](guide.md) | 中文

## 变更

CoinGecko F5 此前接受 `changelog` 或 API 更新日志网址。F5 现在读取所选币种每日的美元行情数据。

## 迁移

1. 将更新日志订阅替换为新的 CoinGecko F5 订阅，输入 `bitcoin` 等 CoinGecko 币种 ID 或对应的规范资产网址。
2. 打开一条已采集的每日记录，确认其中显示所选币种、UTC 日期和美元数值。
