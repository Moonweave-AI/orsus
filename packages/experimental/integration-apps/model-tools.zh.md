# 连接数据集、模型与实验

[English](model-tools.md)

打开**插件 → 应用**，选中服务后点击**连接**。连接检查只读取元数据。生成或推理需要单独执行发送操作，可在审批时查看输入。服务器会收到提交的内容。本机地址指运行集成服务的主机。未启用身份验证的服务请限制在私有环境内。

| 应用 | 设置与操作 |
| --- | --- |
| OpenDataLab | 无需登录。`datasets.get` 接受所有者和仓库名，例如 `OpenDataLab` 和 `SearchQA`。它使用 [OpenXLab SDK](https://pypi.org/project/openxlab/) 的公开数据集元数据接口，只展示仓库信息。受限数据集需要所有者另行授权。该 SDK 接口可能变化。 |
| Cohere | 填写 Cohere API 密钥。[模型列表](https://docs.cohere.com/reference/list-models)显示聊天模型。将 `nextCursor` 作为 `cursor` 传入即可翻页。[Chat v2](https://docs.cohere.com/reference/chat) 接受所选模型 ID 和一条文本提示。 |
| LMArena | 使用 [Arena API 控制台](https://platform.arena.ai/docs/api)中的密钥。[兼容接口](https://help.arena.ai/articles/8105824691-arena-api-api-compatibility-and-integrations)提供账号可用模型及聊天补全。本连接不读取排行榜、投票或私人对战。 |
| MLX LM | 在已安装 [MLX LM](https://github.com/ml-explore/mlx-lm) 的 Apple 芯片 Mac 上启动 `mlx_lm.server --model /path/to/local-mlx-model --host 127.0.0.1 --port 8080`。连接 `http://127.0.0.1:8080`。[服务器](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/server.py)可能列出其他缓存模型，对话只使用指向启动模型的 `default_model`。 |
| ONNX Runtime | 使用[带 ONNX Runtime 后端的 Triton](https://github.com/triton-inference-server/onnxruntime_backend)提供可信本地模型。连接其 HTTP 地址，通常为 `http://127.0.0.1:8000`，填写已加载的模型名称。`model.inspect` 读取[模型配置](https://docs.nvidia.com/deeplearning/triton-inference-server/user-guide/docs/protocol/extension_model_configuration.html)。仅安装 Python 运行库不会启动这一服务。 |
| Aim | 在实验仓库中执行 `aim up` 启动 [Aim](https://github.com/aimhubio/aim)。连接其界面地址，通常为 `http://localhost:43800`，保留配置的路径前缀。`experiments.list` 和 `runs.list` 使用[界面接口](https://github.com/aimhubio/aim/blob/main/aim/web/api/experiments/views.py)。填写实验 UUID 后，可用最后一条运行 ID 作为 `offset` 翻页。接口可用性取决于 Aim 版本。 |

Cohere 和 Arena 要求允许使用计费服务，具体费用及可用范围取决于账号和地区。这两项及 MLX 都通过 `models.list` 读取模型列表。`chat.send` 接受最多 4,000 个提示字符，默认请求 256 个输出词元，最多 1,024 个。返回文本最多保留 4,000 个字符。计费请求结果不明时，请先核对服务商记录再重试。

ONNX 的 `tensor.infer` 支持单输入、单输出 FP32 模型，每个张量允许一至八个正整数维度，最多 1,024 个数值。传入完整的 `shape` 和按行展开的 `values`。模型维度为 `[2]` 且启用批处理时，可发送 `{"shape":[1,2],"values":[2,3]}`。未启用批处理时省略首位批次维度。其他张量类型及多输入模型仅支持查看配置。
