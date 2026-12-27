---
kind: upgrade-guide
description: "移除了活动按钮、主动智能体面板和档案中的职责字段，Dreamer 默认关闭。"
---

# 将主动工作改到各代理的档案中

[English](guide.md) | 中文

## 变更

右上角的活动按钮及其主动智能体面板已移除；正在工作的代理在首页查看，代理的电脑从输入框的设备标签打开。人员和代理档案的 `duties` 字段和标签页已移除，工作区动作不再接受或返回它。已存储的值仍在文件中，但不再显示或写入。组织配置设置了 `dreamerAutoEnabled: false`，代理不再主动发布签到卡片。

## 迁移

1. 写入档案的程序删除 `duties`。
2. 需要代理自行工作时，打开其档案，开启“自己做事”，设置指令、间隔和每日上限。
3. 若要保留 Dreamer，在覆盖层中为 `@moonweaveai/orsus-experimental-heartbeat` 设置 `dreamerAutoEnabled: true`。
4. 在档案上点“现在试一次”进行验证。
