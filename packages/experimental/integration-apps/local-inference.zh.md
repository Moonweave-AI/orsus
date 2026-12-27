# 连接本地文本生成服务

[English](local-inference.md)

启动可信服务并配置本地文本模型。在**插件 → 应用**中选择服务，点击**连接**，填写不含 API 后缀的服务根地址。回环地址指向运行集成服务的主机。请避免公开服务，远程访问时使用 TLS 和访问令牌。代理需放行下表所列接口。连接检查只读取元数据。

| 服务 | 配置与支持的接口 |
| --- | --- |
| [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) | 用 `llama-server -m /path/model.gguf --host 127.0.0.1 --port 8080` 启动单模型服务。`/health` 和 `/props` 提供就绪状态、文件名和槽位数。`/completion` 使用 `n_predict`。 |
| [vLLM](https://docs.vllm.ai/en/stable/serving/openai_compatible_server/) | 运行 `vllm serve /path/model --host 127.0.0.1 --port 8000`。放行[健康检查与版本查询](https://docs.vllm.ai/en/stable/usage/security/)，通过 `/v1/models` 查询上下文限制，通过 `/v1/completions` 续写文本。 |
| [SGLang](https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/entrypoints/http_server.py) | 使用支持 `/model_info` 的单引擎服务，端口为 30000。纯嵌入模型无法生成文本。[原生生成接口](https://docs.sglang.io/docs/basic_usage/sampling_params) `/generate` 使用 `sampling_params.max_new_tokens`。 |
| [LocalAI](https://localai.io/docs/models/setting-up-models/) | 在 8080 端口配置对话模型。放行 `/readyz`、`/version`、`/v1/models` 和 `/v1/chat/completions`。可选操作 `backends.list` 通过[系统接口](https://localai.io/docs/reference/index.print.html)读取已加载的后端和词元速率。此项需要管理员访问权限，无需使用时请保持关闭。 |
| [KoboldCpp](https://github.com/LostRuins/koboldcpp/wiki) | 在 5001 端口加载文本模型。`/api/v1/model` 和 `/api/extra/perf` 返回模型标识和近期性能。`/api/v1/generate` 使用 `max_length`。 |

使用 `models.list` 返回的准确标识。兼容接口未注明生成能力时，请选择支持文本生成的模型。按照连接的发送审批规则核对 `text.generate`。发送前会再次确认模型标识。每次发送一条不超过 4,000 字符的提示，请求输出 1 至 512 个词元，默认 128 个。返回文本最多保留 4,000 字符。单模型服务使用当前模型，llama.cpp 和 SGLang 仅显示路径末段。请求期间请勿切换权重。此集成不安装模型，不调用工具，不支持流式输出。远程服务可能记录提示、加载权重或产生费用。测试使用本地 HTTP 模拟服务。
