# Agent Note: Data Tree 保留数据源权威

Status: implemented

[English](2026-10-30-data-tree-source-authority.md) | 中文

## Problem

Agent 和团队需要跨页面存储、挂载文件和会话日志使用精确身份及可恢复修改。将路径当作身份，或将摘要当作已保留内容，会让移动、编辑和重启后的证据失效。

## Decision

Cantilune Data Tree 协调逻辑对象身份、精确内容版本、有界快照、命名引用和持久变更回执。空间账本持有页面及团队事实，挂载目录持有当前文件字节，会话持有追加式日志。适配器提供这些源，不要求 Git 仓库，也不替换原有存储。

## 决策与参考

[Git 对象模型](https://git-scm.com/docs/gitdatamodel) 区分不可变对象与可变引用。Data Tree 采用这种区分，并让稳定逻辑对象 ID 独立于内容摘要和路径。页面正文修订与当前元数据状态修订彼此独立，因为重命名不必修改正文。快照元数据记录观察到的层级；固定正文引用本身不固定标题或位置。

[VS Code 虚拟工作区](https://code.visualstudio.com/api/extension-guides/virtual-workspaces) 明确不同文件系统的能力差异。Data Tree 适配器声明真实能力并拒绝不支持的操作。文件适配器为已知系统修改维持身份，对外部变化标注观察结果，不仅凭字节相同推断重命名。

[SQLite 原子提交](https://www.sqlite.org/atomiccommit.html) 针对数据库事务，不覆盖任意文件系统和会话修改。因此变更回执跨重启保留每项操作结果及未知结果；不确定写入必须先核对再重放。快照验证重新读取源观察值，分别报告覆盖范围、一致性和可恢复性，不能承诺跨提供方事务。

[S3 条件写入](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html) 展示由源提供的条件替换。文件适配器不宣称具备等价的外部比较交换语义；它检查已观察身份和字节、在可用时原子替换，并报告冲突。其他进程仍可能与可移植文件操作竞态。

[Node 文件系统文档](https://nodejs.org/api/fs.html#caveats) 说明平台和 inode 对文件观察的限制。目录列举核对有界源状态。文件监听通知用于使观察结果失效，不能单独证明对象已删除或历史已保留。

[Local-first 研究](https://www.inkandswitch.com/local-first-software/)、[Merkle-CRDTs](https://research.protocol.ai/publications/merkle-crdts-merkle-dags-meet-crdts/psaras2020.pdf) 和 [Yrs](https://docs.rs/yrs/latest/yrs/) 区分复制与收敛、权限、保留以及应用事务。Data Tree 不仅凭内容摘要声称支持协作收敛。远程复制或协作编辑器可增加适配器并明确一致性能力，无须改变源中立的调用接口。

## Verification

测试覆盖陈旧元数据拒绝、保留版本与仅元数据版本、精确字节窗口、稳定系统移动、源冲突、撤销后的当前授权、无重复写入的持久重试、部分快照、保留二进制内容、隐藏会话过滤、固定前缀翻页及所有者清理。生产配置重放验证原生 Agent 会话发现授权根、解析精确修订，并在团队产物提交前持久记录有界数据工具结果。文件工作台测试保证编辑器字节与所选版本一致，并在冲突时保留未保存草稿。

当前保留规划保护源持有内容、保留字节、命名引用、快照、固定反向链接和已授权的任务证据根。它只建议清理过时的已观察元数据，不清除源内容。名为 accepted 的数据引用只是指针，不能使团队任务通过验收。

## Alternatives considered

单一替代存储要求迁移现有权威数据源，并虚构跨源事务保证。保留各源并注册适配器可以保留真实保证。要求每个挂载项目使用 Git 会排除任意目录，也不能描述页面和会话权限。只有摘要的历史可减少存储，但源字节变化后无法支持精确读取或恢复。

## Consequences

调用方仍能看到源特定的写入及保留能力，必须处理部分结果和未知结果。共享服务集中管理导航、权限交集、引用及回执，适配器保留各源语义。仅元数据观察降低索引成本，同时不承诺可恢复。
