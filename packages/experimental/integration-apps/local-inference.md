# Connect a local text generation server

[中文](local-inference.zh.md)

Run a trusted server with a local text model. In **Plugins → Apps**, select its name and **Connect**. Enter the server root without an API suffix. Loopback refers to the integration host. Keep the service private and use TLS with a bearer token for remote access. A proxy must allow all listed routes. Each connection checks metadata only.

| Server | Setup and supported routes |
| --- | --- |
| [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) | Run `llama-server -m /path/model.gguf --host 127.0.0.1 --port 8080` in single-model mode. `/health` and `/props` report readiness, file name and slots. `/completion` receives `n_predict`. |
| [vLLM](https://docs.vllm.ai/en/stable/serving/openai_compatible_server/) | Use `vllm serve /path/model --host 127.0.0.1 --port 8000`. Allow [health and version](https://docs.vllm.ai/en/stable/usage/security/) plus `/v1/models` for context limits and `/v1/completions` for plain completion. |
| [SGLang](https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/entrypoints/http_server.py) | Use a single engine on port 30000 with `/model_info`. Embedding-only models cannot generate. Native [generation](https://docs.sglang.io/docs/basic_usage/sampling_params) uses `/generate` with `sampling_params.max_new_tokens`. |
| [LocalAI](https://localai.io/docs/models/setting-up-models/) | Configure a chat model on port 8080. Allow `/readyz`, `/version`, `/v1/models` and `/v1/chat/completions`. Optional `backends.list` reads the administrator [system endpoint](https://localai.io/docs/reference/index.print.html) for loaded backends and token rates. Keep that permission disabled if unnecessary. |
| [KoboldCpp](https://github.com/LostRuins/koboldcpp/wiki) | Load a text model on port 5001. `/api/v1/model` and `/api/extra/perf` report its identifier and recent performance. `/api/v1/generate` receives `max_length`. |

Choose the exact identifier from `models.list`. For compatible model lists with unknown generation support, choose a text-capable model. Review `text.generate` under the connection's send approval rule. It rechecks the identifier and submits one prompt of up to 4,000 characters with 1–512 output tokens requested (default 128). The response is clipped to 4,000 characters. Single-model servers use the current model and show only the last path component for llama.cpp and SGLang. Avoid switching weights during a request. No model installation, tool calls or streaming are provided. A remote server can log prompts, load weights or incur charges. Tests use local HTTP fixtures.
