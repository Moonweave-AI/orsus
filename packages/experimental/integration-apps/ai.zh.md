# 研究目录与创作工具

[English](ai.md) | 中文

以下六个公开目录通过固定的 HTTPS 地址提供匿名访问。检索词会发送给所选服务。查询返回元数据和链接，不会下载文件、运行模型或发布记录。

| 应用 | 操作 | 输入 |
| --- | --- | --- |
| [Hugging Face](https://huggingface.co/docs/hub/api) | `models.search`、`datasets.search`、`spaces.search` | 可用 `query` 按仓库名检索 |
| [Kaggle](https://www.kaggle.com/docs/api) | `datasets.search` | 可选检索词 `query` 和从 1 开始的页码 `page` |
| [ModelScope](https://github.com/modelscope/modelscope) | `models.get` | 准确填写仓库所有者 `owner` 和仓库名 `repository`。连接检查读取 Qwen/Qwen3-0.6B。 |
| [OpenML](https://www.openml.org/api_docs) | `datasets.list` | 可选的完整数据集名称 `name` 和从 0 开始的偏移量 `offset` |
| [Zenodo](https://developers.zenodo.org/) | `records.search` | 可在 `query` 中填写检索表达式。匿名请求最多返回 25 条记录，若还有更多匹配项，请缩小检索范围。 |
| [Figshare](https://docs.figshare.com/v2/) | `articles.search` | 提供 `query` 时用只读 POST 搜索，省略时用 GET 列出文章。 |

连接创作服务时，填写应用根地址，无需附加 API 路径。本机默认通过 HTTP 访问 localhost。向远程服务器或代理发送 Bearer 令牌时，请使用 HTTPS。连接检查只验证第一个只读接口是否可访问。

| 应用 | 默认端口 | 操作 |
| --- | --- | --- |
| [ComfyUI](https://docs.comfy.org/development/comfyui-server/comms_routes) | 8188 | `devices.list` 显示可用显存。`queue.list` 返回作业 ID 和状态，不含工作流内容。`queue.cancel` 预览一个排队作业的 ID（`promptId`），再按删除规则请求移除，无法中断正在运行的作业。成功响应表示服务器已接收请求，请再次查询队列确认结果。 |
| [Gradio](https://github.com/gradio-app/gradio/blob/main/gradio/routes.py) | 7860 | `endpoints.list` 从 `gradio_api/info` 读取已命名接口及其参数和返回值数量，不调用这些接口。 |
| [InvokeAI](https://github.com/invoke-ai/InvokeAI/tree/main/invokeai/app/api/routers) | 9090 | `app.version` 和 `boards.list` 分别返回已安装的版本，以及可见画板的名称和图像数量。 |

集成服务限制结果行数和响应字节数。测试使用本地 HTTP 样例验证上述接口。连接器不支持登录私有目录或提交渲染作业。使用结果前，请先验证服务器兼容性。
