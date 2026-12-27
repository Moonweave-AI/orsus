# Research catalogues and creative tools

English | [中文](ai.zh.md)

The six public catalogues use anonymous access to fixed HTTPS hosts. Searches send the entered terms to the selected provider. These operations return metadata and links. They do not download files, run models or publish records.

| App | Operations | Input |
| --- | --- | --- |
| [Hugging Face](https://huggingface.co/docs/hub/api) | `models.search`, `datasets.search`, `spaces.search` | Optional repository search in `query` |
| [Kaggle](https://www.kaggle.com/docs/api) | `datasets.search` | Optional `query` and one-based `page` |
| [ModelScope](https://github.com/modelscope/modelscope) | `models.get` | Exact `owner` and `repository`. The connection check reads Qwen/Qwen3-0.6B. |
| [OpenML](https://www.openml.org/api_docs) | `datasets.list` | Optional exact `name` and zero-based `offset` |
| [Zenodo](https://developers.zenodo.org/) | `records.search` | Optional search expression in `query`. Anonymous requests return up to 25 records. Narrow the query if more matches exist. |
| [Figshare](https://docs.figshare.com/v2/) | `articles.search` | With `query`, search uses a read-only POST. Without it, a GET lists articles. |

For a creative server, enter the application root URL without the API path. Local defaults use HTTP on localhost. Use HTTPS when sending a bearer token to a remote server or proxy. Connection checks use the first read operation and confirm access only to that route.

| App | Default port | Operations |
| --- | --- | --- |
| [ComfyUI](https://docs.comfy.org/development/comfyui-server/comms_routes) | 8188 | `devices.list` reports free VRAM. `queue.list` returns job IDs and states without workflow contents. `queue.cancel` previews a single pending job ID (`promptId`) and requests removal under the delete policy. It cannot interrupt a running job. A successful response acknowledges the request. Check the queue again to verify the result. |
| [Gradio](https://github.com/gradio-app/gradio/blob/main/gradio/routes.py) | 7860 | `endpoints.list` shows named endpoints and counts of parameters and returns from `gradio_api/info`. No endpoints are invoked. |
| [InvokeAI](https://github.com/invoke-ai/InvokeAI/tree/main/invokeai/app/api/routers) | 9090 | `app.version` and `boards.list` report the installed version and visible board names and image counts. |

The integration service limits the number of rows and response bytes. Tests exercise local HTTP fixtures for the documented routes. The connectors do not sign in to private catalogues or submit rendering jobs. Check compatibility with your own server before relying on the results.
