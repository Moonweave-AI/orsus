# Agent Note: 通过存储的逆命令撤销常规操作

Status: proposed

[English](2026-11-28-inverse-command-undo.md) | 中文

## Problem

成员期望撤销常规操作，但各界面若各自实现撤销，可能覆盖之后的修改。

## Proposal

常规操作将逆命令与活动记录一并存储。撤销通过与原操作相同的原生命令路径执行该命令。若自操作以来修订已变化，撤销以“changed since”拒绝。已决定的审批不在此列，遵循[审批人规则](../feature/2026-11-28-approver-rules-and-allowances.zh.md)。

## Alternatives considered

**对整个实体做快照并恢复。** 否决：会丢弃并发修改。

**各界面各自的撤销栈。** 否决：其他界面看不到撤销。

## Acceptance criteria

撤销常规操作会执行其存储的逆命令并到达每个界面。过期修订以“changed since”被拒绝。

## Risks

没有自然逆操作的操作不可撤销，也不显示撤销控件。
