---
kind: upgrade-guide
description: "`workspace.watch` Remote 流现在先发出一个 `seq` 为 0 的订阅确认帧。"
---

# `workspace.watch` 先发出订阅确认

[English](guide.md) | 中文

## 变更

`workspace` Remote 命名空间的 `watch` 流（[workspace-domain](../../../../packages/experimental/workspace-domain/README.zh.md#remote)）以前只发出变更批次，在每个订阅和 `epoch` 内从 1 开始编号。现在它会在 Host 订阅 Space 变更之后，先发出一帧 `{ spaceId, epoch: '', seq: 0, patches: [] }`。在这一帧之后提交的变更都会进入流，因此在它之后发出的查询不会漏掉变更。

这会影响直接读取 `workspace.watch`、并把第一帧不是 `seq: 1` 或 `epoch` 为空视为漏掉变更的代码。本版本的[客户端工作区存储](../../../../packages/experimental/client-workspace-store/README.zh.md)在收到确认后加载其种类。较早版本的存储（例如 Host 升级前打开的浏览器标签页）会在流重新打开时多加载一次，然后收敛。

## 迁移

1. 找出在 `@moonweaveai/orsus-experimental-client-workspace-store` 之外遍历 `workspace` Remote `watch` 流的代码。
2. 把 `seq: 0` 的帧视为订阅确认：在它之后执行初始 `workspace.query`，不要把它算作变更批次或缺口。
3. 确认之后的第一个变更批次在其 `epoch` 内的 `seq` 为 1；出现缺口或新的 `epoch` 仍表示漏掉了变更。
4. 刷新页面或重启加载工作区存储的客户端，使它们使用本版本的存储。
5. 验证方法：打开一个流，检查第一帧 `seq` 为 0 且没有补丁；进行一次变更，检查下一帧 `seq` 为 1。
