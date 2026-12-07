---
description: "在 GPU 环境内运行 ComfyUI 工作流模板的媒体提供方，只通过该环境访问服务器。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-media-comfyui

[English](README.md) | 中文

## 概述

向 `ctx.media` 注册 `comfyui` 提供方。它把文生图、图生图和局部重绘请求转换为 ComfyUI API 格式的工作流，提交给运行在已配置环境内的 ComfyUI 服务器，跟踪任务直至完成，下载图像，并把失败映射为媒体错误。中继进程通过所租用环境的回环地址连接服务器。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当图像生成应在部署方自有的 GPU 上运行（容器内的 `environment-docker`，或经 `environment-ssh` 访问的机器），且成本是算力而非按张计费时，选择本包。请与 `@moonweaveai/cantilune-experimental-media` 一同挂载；环境内必须已有运行中的 ComfyUI 服务器，本包不会安装或启动它。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-media'
  config:
    provider: comfyui
- name: '@moonweaveai/cantilune-experimental-media-comfyui'
  config:
    environment: env_0f6c2a1e
    port: 8188
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `environment` | 必填 | 运行服务器的环境 id。缺失或为空会使加载失败。 |
| `providerId` | `comfyui` | `media` 配置所选的提供方 id。 |
| `host`、`port` | `127.0.0.1`、`8188` | 环境内的回环地址和端口。将 ComfyUI 绑定到 `127.0.0.1` 或 `::1`，并将同一地址填入 `host`。 |
| `relayCommand` | `node` | 环境内运行中继程序的可执行文件。镜像必须包含它。 |
| `relayGraceMs`、`maxConnections` | 2000、4 | 中继进程退出可用的毫秒数，以及一个任务同时保持的最大中继进程数。 |
| `templateDirectory` | 内置 | 模板文件的绝对目录。缺省时使用本包附带的三个模板。 |
| `pollIntervalMs` | 1000 | 检查已提交工作流的间隔毫秒数，至少 50 且小于 `jobTimeoutMs`。 |
| `requestTimeoutMs` | 60000 | 一次 HTTP 请求可用的毫秒数。 |
| `jobTimeoutMs` | 600000 | 从提交工作流到下载最后一张输出图像的毫秒数。服务器任务取消和资源清理另行进行。 |
| `maxOutputBytes` | 64 MiB | 接受的最大 HTTP 响应体，同时限定单张下载图像的大小。 |
| `maxUploadBytes` | 32 MiB | 上传到服务器的最大输入图像。 |
| `imageMicros` | 0 | 每张生成图像的价格，单位为百万分之一美元。默认值不记录花费。 |

插件需要 `media`、`environments` 和 `remoteHelper`。未知键、空的 `environment`、`providerId` 或 `relayCommand`、不属于上述两个回环地址的 `host`、相对的 `templateDirectory`，以及任何无效或无法读取的模板，都会在加载时失败，此时提供方尚未注册。

### 模板

模板是 JSON 文件而不是代码。它保存一个 API 格式的 ComfyUI 工作流，其中形如 `{"$param": "prompt"}` 的值标出请求值的填入位置。

```json
{
  "version": 1,
  "model": "sd15",
  "kind": "text-to-image",
  "sizes": ["512x512", "768x768"],
  "output": "9",
  "workflow": { "5": { "class_type": "EmptyLatentImage", "inputs": { "width": { "$param": "width" }, "height": { "$param": "height" }, "batch_size": { "$param": "count" } } } }
}
```

| 类型 | 必需参数 | 可选 |
|---|---|---|
| `text-to-image` | `prompt`、`width`、`height`、`count` | `seed` |
| `image-to-image` | `prompt`、`image` | `seed` |
| `inpainting` | `prompt`、`image`、`mask` | `seed` |

`model` 用于分组：`model` 相同的模板构成一个媒体模型，每种类型至多一个。`sizes` 列出 `text-to-image` 模板接受的 `WIDTHxHEIGHT` 值，其他类型出现它会被拒绝。`output` 是结果图像所在节点的 id。`image` 和 `mask` 接收提供方已上传的图像文件名。蒙版使用 alpha 通道：透明区域即待修改区域。

加载时会拒绝未知字段、缺少必需参数的类型、该类型不接受的参数、不是参数的对象、列表内的参数、指向不存在节点的连接、缺失的 `output` 节点、超过 1 MiB 的文件、同一模型下同类型的第二个模板，以及空目录。附带的 `sd15` 模板使用检查点 `v1-5-pruned-emaonly.safetensors` 和 `sd-v1-5-inpainting.ckpt`；请把它们复制到你自己的 `templateDirectory`，并改成服务器实际持有的模型。

### 操作

| 媒体操作 | 由谁提供 |
|---|---|
| `generateImage` | 该模型的 `text-to-image` 模板，以 `count` 作为批大小 |
| 不带 `mask` 的 `editImage` | 该模型的 `image-to-image` 模板 |
| 带 `mask` 的 `editImage` | 该模型的 `inpainting` 模板 |

模型缺少编辑所需的模板时，以 `MEDIA_UNSUPPORTED` 失败并指明缺什么。`upscale` 和 `synthesizeSpeech` 不提供，模型也不接受参考图像。提供方要求输出 PNG。生成列出的图像数超过请求数量，或编辑列出多于一张图像时，提供方会在下载前报告失败。

### 失败

提供方将服务器和任务失败报告为 `MEDIA_PROVIDER_FAILED`。模型可见消息使用固定诊断文本和 HTTP 状态码。工作流验证和执行的详细信息见 ComfyUI 服务器日志。超过 `maxUploadBytes` 的输入是 `MEDIA_INVALID_REQUEST`。未挂载子进程运行时的宿主环境是 `MEDIA_PROVIDER_NOT_CONFIGURED`。ComfyUI 没有内容审核，因此提供方自身从不拒绝请求。

### 取消

调用中止、任务超时或插件卸载时，提供方会检查队列，请求删除匹配的待运行工作流，然后再次检查队列。已开始的工作流可能继续运行，因为某些 ComfyUI 版本的中断操作作用于整个服务器。提交响应丢失时，提供方只能按自己提交的提示 ID 查找。某些 ComfyUI 版本会自行分配 ID。如果无法确认取消，提供方会保留原始失败并记录警告，提示重试前检查服务器队列。

<a id="understand-the-implementation"></a>
## 理解实现

**访问服务器。** 每个任务以 `system` 持有者租用配置的环境，在租约的 remote-helper 连接上挂载子进程运行时（宿主环境则使用其已挂载的运行时），并让每个 HTTP 请求走各自的中继进程，该进程在环境内部把标准流复制到服务器的 TCP 端口。中继仅连接所租用环境内的数字回环地址。提供方打包了 `@moonweaveai/cantilune-mcp-client` 的中继实现。关闭任务时按顺序结束所有中继进程、停止运行时、移除连接名并释放租约。中继进程在辅助程序的工作区目录中运行，宿主环境则在宿主进程目录中运行。

**任务。** 提供方用 `POST /upload/image` 以生成的名称上传每个输入图像，填充模板，用 `POST /prompt` 提交，每隔 `pollIntervalMs` 检查 `GET /history/<id>`，并用 `GET /view` 下载输出节点的每张图像。出现历史条目即表示任务结束。提供方在下载图像前检查任务状态和输出数量。任务绑定到调用的信号和提供方自己的关闭信号。上传的输入文件保留在服务器的输入目录中，因为 ComfyUI 没有删除它们的调用。

**模型与价格。** 模板中每个 `model` id 对应一个模型。其操作取决于它的模板，尺寸来自它的 `text-to-image` 模板，每个操作的价格都是 `imageMicros`。每个任务的种子是随机的。

**卸载。** 卸载插件会注销提供方并中止运行中的任务。各任务会保留子进程运行时和租约，直到取消请求与中继关闭完成。

<a id="further-exploration"></a>
## 延伸阅读

- [媒体子系统](../../../docs/subsystems/media.zh.md)：服务、提供方和工具。
- [媒体包](../media/README.zh.md)：提供方接口和类型化错误。
- [环境包](../environment/README.zh.md)：租约与连接。
- [SSH 环境提供方](../environment-ssh/README.zh.md)：通过 SSH 访问的 GPU 机器。

<a id="model-experience"></a>
## 模型体验

### ComfyUI 提供方

#### 模型看到什么

该提供方不注册提示文本或工具 schema。媒体工具的名称和 schema 保持不变。其结果会写出提供方 `comfyui`、模板的模型 id（附带模板为 `sd15`）和成本，对不支持尺寸的报错会列出 `text-to-image` 模板的尺寸。

#### Token 影响

除媒体工具的图像块（其代价与任何图像相同）外，没有直接的 token 影响。

#### KV Cache 影响

不向提示前缀添加任何内容。结果与其他工具结果一样追加。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **进度靠轮询。** 提供方检查历史端点，不打开 ComfyUI 的 WebSocket，因此不报告步骤进度。
- **服务器不受管理。** 环境镜像必须启动 ComfyUI、持有模板所指名的检查点，并包含 `relayCommand` 可执行文件。
- **每个提供方一个环境。** `environment` 只指定一个环境；有多台 GPU 机器的部署，每个提供方 id 挂载一个插件实例。
- **每个任务都重新租用环境。** 一个任务打开自己的租约、运行时和中继进程，因此一批短任务每次都要付出这些准备成本。
- **上传会累积。** 编辑任务的输入图像会留在服务器的输入目录中。
- **只有 PNG 输出且没有参考图。** 模板必须以写出 PNG 的节点结尾，模型也不声明参考图像、放大或语音。
- **模板只验证、不执行。** 本包检查图结构和参数；节点类或模型文件是否存在，要到服务器运行工作流时才知道。
- **GPU 测试只在所有者本地运行。** `tests/gpu.expected.e2e.ts` 需要 NVIDIA Docker Engine、带 ComfyUI 的镜像和 `CANTILUNE_EXPECTED_COMFYUI_GPU=1`。它会等待只读系统统计端点就绪，再提交工作流。`tests/fixtures` 中的交换是人工编写的 API 测试数据。三个工作流的真实录制仍待补齐。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作背景 — 点击展开</summary>

无。

</details>
