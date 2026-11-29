# Agent Note: v7 落地中实验性包保持实验性

Status: proposed

[English](2026-11-28-experimental-packages-stay-experimental.md) | 中文

## Problem

v7 落地会修改许多实验性包，而获得产品功能的包可能在没有决定的情况下滑向产品支持承诺。

## Proposal

v7 落地不升级或重新归类任何包。实验性状态与包承载多少产品界面无关，见[实验性状态](../../../../packages/experimental/README.zh.md#status)一节。

## Alternatives considered

**升级获得产品界面的包。** 否决：升级是独立的支持决定。

## Acceptance criteria

没有包移出 `packages/experimental`，产品包策略保持不变。

## Risks

产品功能继续依赖没有支持承诺的包。
