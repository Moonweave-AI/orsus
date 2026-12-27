# Connect datasets, models and experiments

[中文](model-tools.zh.md)

Choose **Plugins → Apps**, select the service and choose **Connect**. The check reads metadata only. A generation or inference operation requires a separate send action and shows its input for review. The server receives the submitted content. A local address refers to the integration host. Keep unauthenticated servers private.

| App | Setup and operations |
| --- | --- |
| OpenDataLab | No sign-in. `datasets.get` takes an owner and repository name, for example `OpenDataLab` and `SearchQA`. It uses the public dataset metadata route used by the [OpenXLab SDK](https://pypi.org/project/openxlab/). The connection shows repository metadata only. Restricted datasets require separate permission from the owner. The service may change this SDK route. |
| Cohere | Supply a Cohere API key. [Models](https://docs.cohere.com/reference/list-models) lists chat models. Pass `nextCursor` as `cursor` for more. [Chat v2](https://docs.cohere.com/reference/chat) accepts a selected model ID and one text prompt. |
| LMArena | Use a key from the [Arena API dashboard](https://platform.arena.ai/docs/api). The [compatible API](https://help.arena.ai/articles/8105824691-arena-api-api-compatibility-and-integrations) exposes your available models and chat completions. This connection does not read leaderboard rankings, votes or private battles. |
| MLX LM | On an Apple silicon Mac with [MLX LM](https://github.com/ml-explore/mlx-lm) installed, start `mlx_lm.server --model /path/to/local-mlx-model --host 127.0.0.1 --port 8080`. Connect to `http://127.0.0.1:8080`. The [server](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/server.py) may list other cached models. Chat uses only `default_model`, the model specified at startup. |
| ONNX Runtime | Serve a trusted local model in [Triton with the ONNX Runtime backend](https://github.com/triton-inference-server/onnxruntime_backend). Connect to its HTTP address, normally `http://127.0.0.1:8000`, and enter the loaded model name. `model.inspect` reads [model configuration](https://docs.nvidia.com/deeplearning/triton-inference-server/user-guide/docs/protocol/extension_model_configuration.html). A Python runtime installation alone does not serve this API. |
| Aim | Start [Aim](https://github.com/aimhubio/aim) with `aim up` for your repository. Connect to its UI address, normally `http://localhost:43800`, including any configured path prefix. `experiments.list` and `runs.list` use the [UI API](https://github.com/aimhubio/aim/blob/main/aim/web/api/experiments/views.py). Supply the experiment UUID, then the last run ID as `offset` for another page. API availability depends on the installed Aim version. |

Cohere and Arena require access to metered services. Costs and availability depend on your account and region. For both services and MLX, `models.list` reads the model list. `chat.send` takes up to 4,000 prompt characters, requests 256 output tokens by default and allows up to 1,024. Returned text is clipped at 4,000 characters. Avoid retrying an uncertain paid request until you check the provider.

For ONNX, `tensor.infer` supports one FP32 input and output, each with one to eight positive dimensions and up to 1,024 values. Supply the full `shape` and flat row-major `values`. For a model with dimensions `[2]` and batching enabled, send `{"shape":[1,2],"values":[2,3]}`. Omit the leading batch dimension when batching is disabled. Other tensor types and multi-input models support inspection only.
