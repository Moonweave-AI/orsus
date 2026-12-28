---
description: "通过声明式 preset 选择 Agent 的工具、提示词和技能。同一进程可以运行多种组合。配置失败会显示在列表中；现有 Agent 保留已经使用的组合。"
kind: "package-reference"
---

# @moonweaveai/orsus-agent-preset-registry

[English](README.md) | 中文

## 概述

通过声明式 preset 选择 Agent 的工具、提示词和技能。同一进程可以运行多种组合。配置失败会显示在列表中；现有 Agent 保留已经使用的组合。

常驻智能体可以隔离挂载其预设中选定的模块。保留模块沿用原始配置，绑定随智能体一起释放。隔离 `compaction` 的组无论选择了什么都会保留，因此选择模块不会去掉历史压缩。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

预设列表包含锁定选择的预设 ID。使用此类预设的空白会话会保留原组合，即使收到切换到其他预设的请求。

`overlay(ctx, { isolate, rows })` 在单个智能体的预设行之前，于隔离组内组合额外的行，使 `fs` 或 `subprocess` 等服务仅对该智能体解析为叠加行；`overlay(ctx, undefined)` 恢复预设组合。第三个参数指定叠加所在的层（默认 `default`，由环境绑定使用）；各层按首次设置的顺序组合，某一层的变更或失败不影响其他层，因此能力安装器可以与环境的叠加并存。叠加后的世代持有共享修订的一次使用，直到被回收；叠加失败时保留之前的叠加。

### 最小配置

```yaml
- id: agent-preset-registry
  name: '@moonweaveai/orsus-agent-preset-registry'
  config:
    default: standard
- id: preset-standard
  name: '@moonweaveai/orsus-agent-preset'
  config:
    id: standard
    plugins: []
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `default` | 必填 | 未显式指定时使用的 preset ID |

Web 内置定义来自 `orsus-web-app` bundle。定义使用普通插件行；注册表不扫描目录，也不接受 preset 路径。`agent-preset-registry` 条目的 volatile 字段 `selectedDefault` 保留用户默认值，新会话优先使用它而不是部署 `default`。profile patch 仍可能带有已废弃的 `modeSelectionEnabled` 字段；注册表未声明该字段，既不读取也不重写它。 选择器隐藏标为 `listed: false` 的定义，配置的默认预设仍会显示。专用入口和已保存会话可按 ID 使用这些预设。

`read` Remote 按 entry-list YAML 方言返回声明的子插件列表，保留 `!!js` 条件。创造模式将完整组合写入 bundle 补丁。`managedPresets` volatile 字段保存经身份验证的配置表单提交的预设，字段包含显示信息、原样追加的系统指令，以及可选的文件读取、编辑和搜索工具。宿主解析已安装的模块，会话沿用常规的模型和权限设置。移除表单预设后，新会话选择器隐藏该预设，已有会话仍可按 ID 查找其定义。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

每个声明在启动时创建注册表拥有的 scope 和内存 Loader 树。更新或移除声明会让旧代际退役；Agent、子 Agent 和临时历史读取各自持有引用，最后一个引用释放后才销毁插件树。插件注册继承 preset scope，Agent scope 的父链接决定可见性；Agent loop 仍由宿主共享。

preset 的服务提供方及其消费方必须共享同一个 `cordis:group` 隔离 realm。条目局部隔离不会沿 Agent 注册 scope 传播：组外的普通 Context 查找（包括 `agent.ctx`）仍选择 Host realm。`agentPresets.serviceFor()` 显式检查保留的组合，不改变普通服务查找。

激活审计检查导入失败、缺失服务和向全局泄漏的服务。导入失败、激活失败和泄漏会拒绝挂载。等待 Host 服务的行保持挂载，每次读取和绑定都在 Host Loader 树结算后重新审计，因此启动顺序不决定结果。失败只禁用该定义的新绑定。会话日志保存 preset ID 和空白会话的切换记录；重启恢复使用该 ID 的当前定义，缺失时拒绝恢复。若空白会话已记录所请求的 preset 且正运行其当前版本，`select` 不做任何改动，也不追加切换记录或触发 `tools/change`。

`inspectCompositions()` 读取本注册表仍保留的全部代际；传入 Agent 上下文时只选择它绑定的精确代际，在此没有绑定时返回空列表。每个 `AgentPresetInspection` 包含 preset ID、纯数据形式的活动模块引用及解析基址，以及泄漏的服务名。检查器查询运行中的服务，而不是模块级挂载表；结果不包含 Loader 树或 fiber。这些记录定义在 [composition-inventory.ts](src/composition-inventory.ts) 中。

| 文件 | 职责 |
|---|---|
| [index.ts](src/index.ts) | 注册、代际与 Agent 绑定 |
| [mount.ts](src/mount.ts) | 隔离插件树与激活审计 |

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Scope](../../core/scope/README.zh.md) — 注册隔离。
- [Agent](../../core/agent/README.zh.md) — 会话运行时。
- [Cordis](../../../docs/cordis-primer.zh.md) — 插件配置与生命周期。

<a id="model-experience"></a>
## 模型体验

### Preset 选择

#### 模型看到的内容

选定预设的插件提供模型可见的工具与提示词片段。表单预设另将保存的 `instructions` 原样追加为系统提示词片段。

#### Token 影响

表单预设增加其指令文本占用的 token。每个挂载的插件行声明自己的工具和片段。

#### KV Cache effect

已有 Agent 保留插件和提示词。新 Agent 从当前定义构建前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- preset 不是安全沙箱：YAML 及插件可以执行 Host 代码。用户覆盖替换完整子插件列表，不自动合并内置列表的未来更新。进程退出后不保存旧代际的插件实现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
