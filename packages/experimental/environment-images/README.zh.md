---
description: "环境镜像：env-core、env-gui、env-gpu 的多架构配方、按摘要固定的目录、SBOM 清单与按所有者共享的缓存方案。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-environment-images

[English](README.md) | 中文

## 概述

保存三个环境镜像（`cantilune/env-core`、`cantilune/env-gui`、`cantilune/env-gpu`，各含 `linux/amd64` 与 `linux/arm64`）的构建配方，记录每个已构建镜像摘要及其 Syft SBOM 的目录 `images/images.json`，以及 `ctx.environmentImages`：Docker 与 Apple container 提供方用来解析镜像的、经过校验的只读 API。目录中不带 `sha256` 摘要的引用在加载时以 `IMAGE_NOT_PINNED` 失败。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [实测启动时间与空闲内存](#measured-startup-time-and-idle-memory)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

任何用本仓库镜像运行隔离环境的部署都应挂载本插件。提供方调用 `ctx.environmentImages.resolve('env-core')` 取得写入 `EnvironmentSpec` 的、按摘要固定的 `ImageRef`，调用 `cachePlan()` 取得让环境使用共享包缓存所需的卷与变量。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-environment-images'
  config:
    catalogPath: /abs/path/to/packages/experimental/environment-images/images/images.json
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `catalogPath` | 必填 | `images.json` 的绝对路径。SBOM 文件相对其所在目录读取，并按记录的 SHA-256 校验。 |
| `registry` | `''` | 拼在目录引用前的镜像仓库前缀，不带结尾斜杠。为空时保持 `cantilune/<name>@sha256:...`。 |
| `platforms` | `[linux/amd64, linux/arm64]` | 每个目录镜像必须提供的平台；第一个是 `resolve()` 的默认平台。 |
| `cache.volumeName` | `cache` | 逻辑卷名；环境服务按所有者为其限定作用域。 |
| `cache.mountPath` | `/cache` | 环境内的绝对挂载路径。 |
| `cache.uvDir`、`cache.pixiDir` | `uv`、`pixi` | 挂载点下分别供 `UV_CACHE_DIR` 与 `PIXI_CACHE_DIR` 使用的不同子目录。 |

未知键、相对的 `catalogPath`、带结尾斜杠的仓库前缀、空或重复的平台、格式错误的缓存位置、未固定的目录引用、缺失或被改动的 SBOM，以及缺少已配置平台的镜像，都会在加载时失败，且不注册任何内容。

### 解析镜像

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-experimental-environment-images'

declare const ctx: Context

const image = ctx.environmentImages.resolve('env-core', 'linux/arm64')
const cache = ctx.environmentImages.cachePlan()
const spec = await ctx.environments.resolve({
  provider: 'docker',
  image: image.ref, // cantilune/env-core@sha256:<index digest>, valid on both platforms
  volumes: [cache.volume],
})
// The provider also sets cache.env (UV_CACHE_DIR, PIXI_CACHE_DIR) in the container.
```

`ref` 指向多架构索引；`platformRef` 指向单平台清单。对尚未构建的镜像或不可用的平台，`resolve()` 抛出 `ENVIRONMENT_INPUT_INVALID`。

<a id="understand-the-implementation"></a>
## 理解实现

**镜像。** `env-core` 含辅助程序、shell 工具、git、ripgrep、Node 22、带 CPython 3.12 的 `uv` 以及 `pixi`。`env-gui` 基于 `env-core`，增加 Chromium、虚拟显示、VNC、字体、LibreOffice、Pandoc、Graphviz 与 PlantUML；显示、VNC 与 Chromium 已安装但在首次使用时才启动。`env-gpu` 基于 `env-core`，增加 CUDA 运行时库；宿主机驱动库由容器运行时注入。辅助程序安装在 `/opt/cantilune/helper`，其 SHA-256 位于 `/opt/cantilune/helper.sha256`，辅助程序连接在就绪前会校验它。`env-core` 还把零依赖的 `egress-relay.mjs` 安装在 `/opt/cantilune/egress-relay.mjs`（`COPY --chmod=0555`，冒烟测试执行 `node --check`），`environment-docker` 将其作为第一个进程运行，把容器环回端口转发到出站服务的 Unix 套接字。大型语言栈不内置：它们来自共享 `/cache` 卷之上的 `uv` 或 `pixi` 锁文件。

**配方。** `images/<name>/recipe.json` 列出平台、`sourceDateEpoch`、构建输入、冒烟测试工具与 `lazyServices`；Dockerfile 位于其旁。`lazyServices` 按启动顺序列出按需进程（`name`、`argv` 与 `settleMs`，即确认进程仍存活的等待时间）；只有 `env-gui` 声明了它们：显示、VNC 与 Chromium。目录会复制这些声明，`lazyServicesOf(image)` 按索引或平台引用作答，插件通过 `ctx.environments.registerLazyServiceSource()` 注册目录，使 `ensureGui()` 能启动它们。Chromium 条目未设置沙箱参数，由浏览器插件负责。每个 `FROM` 与 `COPY --from` 引用都以按摘要固定的构建参数传入：要么是 `images/base-pins.json` 中的第三方基础镜像，要么是目录中的父镜像。`apt` 从源日期对应的 Debian 快照安装，因此重建时看到相同的软件源。当某个固定项仍无摘要或父镜像尚未构建时，`parseRecipe` 与 `resolveRecipeInputs` 以 `IMAGE_NOT_PINNED` 失败。

**目录与可复现性。** `buildCatalogEntry` 是配方、Dockerfile 文本、已解析输入与构建报告的纯函数：相同输入得到相同条目与相同 SBOM 清单，构建日期由 `sourceDateEpoch` 推导，从不读取时钟。`recipeDigest` 以键排序的 JSON 对它们整体取哈希，因此改动固定项、Dockerfile 或父镜像都会改变条目。`images/images.json` 由 `images/reports/` 中已提交的构建报告推导；两者不一致时 `tests/reproducible-build.spec.ts` 失败，`DSH_IMAGES_WRITE=1` 会重写该文件。

**构建。** `images/build.sh` 用 `docker buildx` 构建多架构索引并推送，读取索引与各平台摘要，为每个平台运行 Syft 生成一份 SPDX JSON SBOM，并写入 `images/reports/<name>.json`。构建顺序为 `env-core`，随后是 `env-gui` 与 `env-gpu`。

**缓存。** `cachePlan()` 返回一个卷，以及其挂载路径下的 `UV_CACHE_DIR` 与 `PIXI_CACHE_DIR`。镜像创建归 `agent` 用户所有的 `/cache`，因此新的命名卷可写。环境服务按所有者为卷名限定作用域，所以缓存在同一所有者的所有环境间共享，在不同所有者之间相互独立。

<a id="measured-startup-time-and-idle-memory"></a>
## 实测启动时间与空闲内存

数据来自 `tests/smoke.e2e.ts`，它为每个镜像输出一行 `IMAGE_MEASUREMENT`：启动时间为从 `run` 到首次 `exec` 应答的耗时，空闲内存为 5 秒无活动后从容器 cgroup 读取的 `memory.current`（含页缓存）。无容器运行时或无已构建目录时，该测试自行跳过。下表尚无任何实测值。

| 镜像 | 平台 | 启动时间 | 空闲内存 | 测量环境 |
|---|---|---|---|---|
| `env-core` | `linux/arm64` | 待 Lead 实测 | 待 Lead 实测 | 待定 |
| `env-core` | `linux/amd64` | 待 Lead 实测 | 待 Lead 实测 | 待定 |
| `env-gui` | `linux/arm64` | 待 Lead 实测 | 待 Lead 实测 | 待定 |
| `env-gui` | `linux/amd64` | 待 Lead 实测 | 待 Lead 实测 | 待定 |

<a id="further-exploration"></a>
## 延伸阅读

- [环境包](../environment/README.zh.md)：`ctx.environments`、`ImageRef` 以及在创建时应用的 `IMAGE_NOT_PINNED` 规则。
- [SSH 环境提供方](../environment-ssh/README.zh.md)：绑定主机而非镜像的提供方。
- [智能体环境设计](../../../.agents/notes/proposed/architecture/2026-12-03-agent-environments.zh.md)：本包背后的镜像与缓存决策。

<a id="model-experience"></a>
## 模型体验

### 环境镜像

#### 模型看到什么

本包不注册提示文本或工具模式。模型只通过现有 shell 与文件工具使用已绑定镜像中安装的工具（`git`、`rg`、`node`、`uv`、`pixi`，以及 `env-gui` 中的浏览器与文档工具）。

#### Token 影响

无直接 token 影响。

#### KV Cache 影响

本包不追加或修改任何模型可见消息，因此已有的提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **尚未记录任何已构建镜像。** `images/images.json` 不含任何镜像，`images/base-pins.json` 中每个固定项的摘要都是 `null`，因为固定与构建需要网络和容器运行时。在 Lead 固定基础镜像、运行 `images/build.sh` 并重新生成目录之前，`resolve()` 对每个镜像都以 `ENVIRONMENT_INPUT_INVALID` 失败。
- **未使用 `environment_image` 存储域。** 目录是已提交的文件，因此没有域或表；若部署需要按部署保存的镜像记录，则需要修改 `environment` 包。
- **`env-gpu` 的 GPU 访问未经测试。** 配方复制 CUDA 运行时库；GPU 直通属于 `environment-docker`（S1-15），仅有本机冒烟。
- **缓存内容不做完整性校验。** `uv` 与 `pixi` 自行校验其下载内容；卷本身在同一所有者内被信任。
- **中继文件不在配方摘要内。** `buildCatalogEntry` 对配方、Dockerfile 文本与解析后的输入取摘要，不包含 Dockerfile 所复制文件的内容，因此仅修改 `egress-relay.mjs` 不会改变条目，直到 Dockerfile 或配方改变。
- **`images/build.sh` 尚未运行。** 脚本与 Dockerfile 已编写但未执行；首次构建可能需要小幅修正。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

同步测试把 `images.json` 与 `images/reports/*.json` 推导的内容比较。改变摘要的重建必须提交其新报告，`DSH_IMAGES_WRITE=1` 会重新生成 `images.json`。

</details>
