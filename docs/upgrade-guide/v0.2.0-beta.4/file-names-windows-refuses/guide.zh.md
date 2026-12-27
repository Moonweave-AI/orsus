---
kind: upgrade-guide
description: "“文件”在所有系统上都会拒绝 Windows 无法保存的名称。"
---

# 重命名 Windows 不接受的文件名

[English](guide.md) | 中文

## 变更

此前，macOS 和 Linux 上的“文件”接受 Windows 无法保存的名称。现在，在所有系统上新建、重命名、移动或导入为此类名称都会被拒绝。被拒绝的名称包括 `CON`、`PRN`、`AUX`、`NUL`、`COM1` 至 `COM9`、`LPT1` 至 `LPT9`（无论是否带扩展名），以及以点或空格结尾的名称。已有文件保留原名，仍可打开。

## 迁移

1. 修改会创建此类名称的脚本、自动化和智能体指令，例如将 `aux.md` 改为 `aux-notes.md`。
2. 如果文件夹也在 Windows 上使用，请重命名其中已有的此类文件。
3. 在“文件”中新建改后的名称进行验证。
