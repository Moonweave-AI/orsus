---
description: "具名实验性转写 Provider 及取消操作的所有权。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-speech-to-text

[English](README.md) | 中文

## 概述

此服务定义通过 `ctx.speechToText` 选择具名语音识别器。消费者先解析请求再执行，Provider 独立注册。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

通过[语音输入 Bundle](../voice-input-bundle/README.zh.md)加载，或组合此服务、Provider 与消费者。`defaultProvider` 为必填项，选择确切的注册 id；Bundle 提供 `sensevoice-local`。`language` 提供省略的语言提示。缺失或重复的 Provider 会明确报错。

提供方通过 `downloadSources` 公布准备阶段可用的源。`prepare(id, options)` 为单次任务转发可选的 `downloadSource`；提供方校验选择，并拒绝在准备期间改源。省略时沿用提供方策略。下载源选择不属于持久化的识别偏好。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者信息 — 点击展开</summary>

`resolve()` 捕获 Provider 实例、录音和语言。`transcribe()` 拒绝已撤销或替换的注册。`resolveStream()` 应用组合配置默认值，校验单声道 PCM-16 采样率（`16000`、`24000` 或 `48000` Hz），检查 Provider 可用性与语言支持，并在 Provider 未实现 `openStream()` 时明确报错。`openStream()` 接受已解析的 `SpeechStreamSpec` 或原始 `SpeechStreamRequest`，将调用方取消信号与注册生命周期合并，并追踪所有活跃流，使卸载 Provider 或释放服务时会中止并等待每个活跃流完成清理。注册的清理函数先拒绝新请求，再取消已接收的请求与活跃流并等待清理完成；Provider 必须响应取消。服务不会回退到其他识别器或上传音频。

`defaultProvider` 与 `language` 是 volatile Config 字段：`configure()` 通过 `settings` 服务把传入的字段写入本插件的 profile 条目，运行中的实例无需重挂载即可读到更新值；保存覆盖值之前使用组合配置默认值。Settings 使用条目配置中的 id（`entry.options.id`）定位条目，不包含 Loader 的 Include 路径。没有 `settings` 或 profile 条目时 `configure()` 失败，并在保存前拒绝所选 Provider 不支持的语言。Provider 通过 `languages` 公布支持的语言提示，通过 `streaming` 公布实时流式支持；`resolve()` 与 `resolveStream()` 在识别前校验所选提示。观察者通过完整 `SpeechSnapshot` 接收 Provider 拥有的准备状态；关闭观察者不会取消准备。

`./wave` 辅助函数为 Remote 消费者与原生识别进程校验规范的 16 kHz 单声道 PCM16 WAV。`./fake-stream` 入口（同时由包根入口重导出）提供 `FakeSpeechStreamProvider`，用于无密钥测试中确定性地编排或交互控制流式语音事件。

需要下载并加载本地资源的提供方共用包根入口的三项导出。`SpeechPreparationProgress` 保存准备状态，按每次发布的阶段推进步骤，并限制同一未完成下载的进度通知频率。`orderSourceUrls()` 将首个响应 HEAD 探测的镜像排到最前，其余镜像保留作回退。`classifyDownloadFailure()` 将传输或文件系统错误归纳为原因与可识别的错误码，不带错误消息。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[语音输入子系统](../../../docs/subsystems/voice-input.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

无，因为录音与准备不进入模型请求；之后的文字由普通用户提交拥有。

#### KV 缓存影响

没有直接影响；普通提交拥有消息内容。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 服务不包含语音合成方法。未实现 `openStream()` 的 Provider 仅支持完整录音转写。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者信息 — 点击展开</summary>

无。

</details>
