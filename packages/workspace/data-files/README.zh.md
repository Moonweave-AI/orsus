---
description: "浏览、版本化、保留和恢复获授权的挂载项目文件，无需将其收录为页面。"
kind: "package-reference"
---

# @moonweaveai/cantilune-data-files

[English](README.md) | 中文

## 概述

浏览挂载项目目录，保留精确文件检查点，并在后续编辑后恢复这些字节。文件留在关联目录中。系统移动保持对象身份，包括已观察到的后代；无法配对的外部移动创建新的已观察身份。保留版本消耗配置的存储预算。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

将此插件与 Data Tree、Space、Workspace 和领域存储一起挂载。其来源为 `files`；每个挂载是一个来源范围，其根对象为 `root`。每次查询重新检查当前空间管理员角色、可信调用方授权和可选工作集。写入还要求当前主机拥有活跃挂载写入者身份。可信调用方通过 `DataAccess.authorize` 提供当前 Agent、工作集和沙箱授权。

文件读取返回有界 UTF-8 文本或精确 base64 字节；截断 UTF-8 字符的字节窗口保持 base64。历史区分当前来源字节、已保留精确字节和仅元数据观察。检查点保留拒绝过大文件或耗尽的存储预算。目录创建使用 `objectKind: container`；文件创建和编辑携带完整 UTF-8 或 base64 内容。变更要求当前对象版本。删除将来源移动到同挂载内的保留回收位置；恢复将其返回未被占用的原位置。恢复已保留文件内容创建新的当前版本。编辑、创建、移动、重命名和删除会以 `forbidden` 拒绝 Git 元数据（`.git` 以及文件系统视同它的写法）；读取不受影响。

目录查询检查有界直接条目清单，即使没有文件系统事件也协调缺失条目。分页修订变化时需要重新列举。生成的[配置目录](../../../docs/config-catalog.zh.md)定义可接受字段；插件配置限制目录扫描、响应条目、完整文件读取、保留字节、身份、版本和回执。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`data_files` 领域存储身份、不可变观察、可选精确 base64 字节和变更意图。意图先于来源发布写入持久存储。已完成回执保留原始结果版本。重启协调验证预期目标摘要或已移动的文件系统身份，绝不重放结果不明的来源操作。目标不匹配时保持 `unknown_outcome` 供检查。一次领域发布共同更新所有已知后代位置。

路径验证拒绝遍历和保留回收名称。子符号链接呈现为链接，绝不打开读取内容或作为目录遍历。读取通过同一个不跟随链接的文件句柄取得元数据和字节；目录身份在发布前和 I/O 后检查。文件替换先创建私有、排他打开的同目录临时文件，再以原子重命名发布。这些检查检测可观察的来源竞争；它们不实现原生条件写入。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Data Tree](../data-tree/README.zh.md)——来源无关引用和快照。
- [Space](../space/README.zh.md)——实时挂载授权。
- [Workspace](../workspace/README.zh.md)——关联主机目录。

-----

<a id="model-experience"></a>
## 模型体验

通过 `@moonweaveai/cantilune-data-tree` 的消费方间接影响模型。

#### KV 缓存影响

无直接影响。此插件不组装模型请求。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- `conditionalWrite` 和 `watch` 为 false。查询协调有界目录观察；没有后台监听器承诺持续同步。
- 可移植 Node 没有目录相对重命名原语。父目录身份检查缩小解析到系统调用之间的竞争，其残留限制与[文件系统沙箱](../../fs/fs-sandbox/README.zh.md)相同。外部进程可在检查与系统调用之间修改父目录；此提供方不承诺内核强制的文件系统边界。
- 文件替换和来源元数据提交分别发布。崩溃持久性取决于配置的存储后端和主机文件系统；结果不明时需要协调。
- 未保留字节的历史观察无法恢复。有界来源读取缓冲完整文件；`streaming` 为 false。
- 索引限制停止进一步增长，而不删除证据。此包不自动收集历史或回收文件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护上下文——点击展开</summary>

适配器在关闭领域前等待已接纳操作结束。保留的 `.cantilune-data-trash-` 命名空间归可逆文件删除所有，并从普通清单中排除。

构建工作区产物后，从仓库根目录运行所属包的本地诊断。三个全新普通 Node 进程各自列举分布在 111 个目录中的 1,000 个小文件，读取一个 8 MiB 二进制文件，并协调 20 次外部重命名和重写。每个进程结束后移除生成的临时目录。JSON 输出包含原始延迟样本、强制 GC 后的堆端点、采样 RSS、追赶延迟和失败次数。空索引扫描可能使用已预热的文件系统缓存；此诊断不涵盖并发会话、长页面、UI 和模型或网络工作，也不定义性能阈值。

```sh
cd packages/workspace/data-files
../../../node_modules/.bin/esbuild tests/filesystem.perf.ts --bundle --platform=node --format=esm --packages=external '--external:@moonweaveai/*' --outfile=.dsh-build/filesystem.perf.mjs
node --expose-gc .dsh-build/filesystem.perf.mjs
```

</details>
