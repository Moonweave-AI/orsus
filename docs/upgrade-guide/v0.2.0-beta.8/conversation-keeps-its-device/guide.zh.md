---
kind: upgrade-guide
description: "每个对话对应一台设备和一个文件夹；已开始的对话保持不变，选择其他位置会在那里打开新对话。"
---

# 在发送第一条消息前选择设备和文件夹

[English](guide.md) | 中文

## 变更

现在每个对话都有固定的一对信息：设备（本机、SSH 主机或智能体电脑）以及该设备上的一个文件夹。对话栏和“文件”始终显示同一对信息，在一处更改，另一处会同步更改。

发送第一条消息之前，可以随意更换设备和文件夹。发送之后，对话会保持原来的设备和文件夹，因为其中的文件和终端都属于那台设备。此时选择其他设备或文件夹，会在那里打开新对话。

面向开发者：`working-directory/change` 事件带有可选的 `location`；没有该字段的旧事件表示之前记录的文件夹。`environmentView.switchTarget` 和 `environmentView.selectTargetDirectory` 会以 `environmentView/in-use` 拒绝已开始的对话，并且不等连接就绪就返回。`directoryPicker.list` 和 `workspaceFiles.list` 在中止信号之前增加了一个选项参数。不在本机上的文件夹会返回代码 `WORKING_DIRECTORY_NOT_ON_HOST`。

## 迁移

1. 现有对话无需更改。如果某个对话显示的文件夹属于另一台设备，请重新选择一次设备和文件夹；Orsus 会在那里打开新对话。
2. 在自己的插件中调用 `directoryPicker.list` 或 `workspaceFiles.list` 时，请在信号之前传入 `undefined` 或 `{ fresh: true }`。
3. 在自己的插件中，请打开新对话，而不是把已开始的对话移到另一台设备。
