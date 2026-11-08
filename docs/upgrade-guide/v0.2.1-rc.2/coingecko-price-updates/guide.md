---
kind: upgrade-guide
description: "CoinGecko F5 replaces the API changelog selector with a coin ID or CoinGecko asset URL."
---

# CoinGecko F5 reads daily asset prices

English | [中文](guide.zh.md)

## Change

CoinGecko F5 previously accepted `changelog` or the API changelog URL. F5 now reads daily USD market data for a selected coin.

## Migration

1. Replace a changelog subscription with a new CoinGecko F5 subscription. Enter a CoinGecko coin ID such as `bitcoin` or its canonical asset URL.
2. Open a retained daily row and confirm that it shows the selected coin, UTC date, and USD values.
