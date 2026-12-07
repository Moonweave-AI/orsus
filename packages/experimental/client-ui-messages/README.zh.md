---
kind: package-reference
description: Web 和 Desktop 共用的消息插件配置控件。
---

# @moonweaveai/cantilune-experimental-client-ui-messages

[English](README.md) | 中文

## 概述

此可选浏览器插件向 Plugins 中消息插件的组件页面提供配置控件。Web 和 Desktop 加载相同的 client 导出。它通过现有带版本校验的宿主配置表单编辑原生运行时设置及账号/会话授权范围。

## 目录

- [组合](#composition)
- [编辑](#editing)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="composition"></a>
## 组合

可选的[消息 bundle](../messages-profile/README.zh.md) 将此插件与 `@moonweaveai/cantilune-experimental-messages` 一同挂载，后者的组件 id 为 `messages`。页面在 `plugins.row.config` 中为 `@moonweaveai/cantilune-experimental-messages-profile#messages` 注册。此浏览器插件卸载时撤回页面。两个插件都不加入已发布的默认组合。

<a id="editing"></a>
## 编辑

页面暂存消息查询权限、存储路径、可执行程序校验哈希、生命周期上限、已授权账号及会话。ID 用逗号分隔；会话列表为空时，允许已授权账号下的全部会话。保存以开始编辑时的版本提交一次原子修改。保存被拒绝时保留草稿并显示错误。宿主表单只读或不可用时不能提交。Provider 凭据通过独立的遮蔽只写操作提交，不进入配置草稿。宿主在下一次消息查询前应用已接受的运行时变更。设置组件必须保持启用，才能提供表单。原生存储授权由独立按钮触发，并绑定已接受的目录和可执行程序摘要；后台启动不能显示 macOS 钥匙串弹窗。已暂停的微信来源提供独立的显式授权操作，让固定读取器访问已有密钥；启用来源不会自动触发授权。已配置的本机 QQ 桥接提供启用开关、历史同步和 QQ 副本登录窗口，不显示外部 provider 注册入口。 微信使用自定义下载目录时，可在来源的 `media.file_roots` 数组中授权该绝对路径。采集只读取目录中名称、大小和摘要均与消息匹配的文件。 已安装的本地 QQ 桥接支持下载统计时，来源状态会显示汇总数据。

宿主校验 macOS Desktop 随包程序后，将服务或读取器的可执行文件和 SHA-256 两项一并留空，即可使用对应的随包组件。填写显式路径和摘要仍会选择该配置的组件。选择随包程序本身不会授予其访问凭据的权限。

来源报告 `source_access_denied` 时，页面单独显示操作系统目录权限的修复提示，与一般采集失败区分。在 macOS 上准备本地 QQ 副本时，会暂存应用启动模式；保存后，停止采集仍保留客户端登录。启动归属见[消息插件](../messages/README.zh.md)。

<a id="model-experience"></a>
## 模型体验

### 授权设置

#### 模型可见内容

此页面不贡献提示词或工具。已接受的账号和会话授权范围限制宿主消息插件后续的 `messages_get` 查询结果。

#### Token 影响

没有直接 token 影响。配置控件和草稿不会进入模型请求。

#### KV Cache 影响

页面不增加请求 token。已接受的授权修改影响后续消息工具返回哪些记录；工具所有者决定由此产生的历史及缓存行为。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 已接受的设置控制周期微信文本来源、原生重连和托管 QQ 启动。去正文的健康状态独立于模型 Session 观察。历史同步持久化且可取消；QQ 准备、凭据替换、登录码显示、账号导出、第一版文本 JSONL 导入和暂停来源后的删除均调用已认证宿主操作。
- 微信发现和更换密钥的获取流程、原生可执行程序分发、媒体管理和真实三端采集验收仍不可用。来源配置本身不代表采集成功。
- 此贡献针对文档规定的 `messages` profile 组件 id。其他组件 id 需要独立页面注册。原生可执行程序打包及平台采集支持由宿主插件负责。

### 开发备注

页面使用共享设置控件和语言字典。测试覆盖原子保存、版本冲突、校验、不可用/只读表单及 fiber 清理。真实 Web profile 测试加载 bundle、保存设置、刷新浏览器，并检查 390px 窗口。

暂停本地 QQ 桥接后，可通过宿主准备配置提供 Python、原版 QQ 应用和目标位置的绝对路径，以及准备和停止超时。本地 QQ 采集暂停时可以在设置页编辑应用路径和超时。宿主默认使用已安装的 Apple 命令行工具 Python，也可通过宿主配置指定解释器。设置页操作会准备独立副本，并暂存启动配置，保存后生效。采集通过单独的开关启用。
