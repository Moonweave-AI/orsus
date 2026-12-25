---
kind: upgrade-guide
description: "撤销、保存文件和转发会直接拒绝，不再覆盖外部修改，也不会留下部分副本。"
---

# 撤销不再覆盖之后的修改

[English](guide.md) | 中文

## 变更

当磁盘上的文件或文件夹已不是某次操作留下的内容时，撤销该次写入或创建会以 `file.changed-outside` 拒绝。撤销新建文件夹时，如果其中已有内容（无论在 Orsus 内还是外添加），以 `file.folder-not-empty` 拒绝。`writeFile` 接受可选的 `expectedBody`，并以同样方式拒绝。对列表尚未记录的文件使用带 `upsert` 的 `createFile` 时，会保留原文本供撤销；无法保留时（不是文本文件，或大于 `maxInlineBytes`）以 `file.exists` 拒绝。覆盖字节不是 UTF-8 的文件会被拒绝（`file.not-utf8`）。没有 `expectedBody` 的已保存写入撤销记录会被拒绝（`file.undo-unverifiable`）。`workspace/undo` 返回被拒绝的逆操作的状态和原因，而不是 `undo.blocked`。如果某次还原之后文件又被编辑，还原对应的 `before-restore` 点会以新原因 `changed` 拒绝。`forwardMessage` 会拒绝发送者可读但已退出的对话；任何一个副本失败时，不留下任何副本。没有标题的会话在访问申请中以空标题表示。

## 迁移

已保存的数据无需处理；较早版本记录的写入无法再撤销，需要手动改回。匹配 `undo.blocked` 的客户端还需要处理逆操作的原因键。按还原拒绝原因分支的客户端需要处理 `changed`。显示访问申请标题的客户端需要自行为空的会话标题措辞。
