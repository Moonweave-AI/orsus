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
    registry: registry.example.com/team   # serves the catalog references
    platforms: [linux/arm64]              # the platforms the shipped catalog was built for
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `catalogPath` | 必填 | `images.json` 的绝对路径。SBOM 文件相对其所在目录读取，并按记录的 SHA-256 校验。 |
| `registry` | `''` | 拼在目录引用前的镜像仓库前缀，不带结尾斜杠。为空时保持 `cantilune/<name>@sha256:...`。随附目录不含仓库，因此部署总要设置它。 |
| `platforms` | `[linux/arm64]` | 每个目录镜像必须提供的平台；第一个是 `resolve()` 的默认平台。随附目录只覆盖 `linux/arm64`；目录有 `linux/amd64` 后再列出它。 |
| `cache.volumeName` | `cache` | 逻辑卷名；环境服务在创建时追加所有者后缀。 |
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
  image: image.ref, // <registry>/cantilune/env-core@sha256:<index digest>
  volumes: [cache.volume], // scope 'owner': one volume for every environment of the owner
})
// The provider also sets cache.env (UV_CACHE_DIR, PIXI_CACHE_DIR) in the container.
```

`ref` 指向多架构索引；`platformRef` 指向单平台清单。对尚未构建的镜像或不可用的平台，`resolve()` 抛出 `ENVIRONMENT_INPUT_INVALID`。

<a id="understand-the-implementation"></a>
## 理解实现

**镜像。** `env-core` 含辅助程序、shell 工具、git、ripgrep、Node 22、带 CPython 3.12 的 `uv` 以及 `pixi`。`env-gui` 基于 `env-core`，增加 Chromium、虚拟显示、VNC、带 D-Bus 的 Xfce 桌面、`xdotool`、ImageMagick、Thunar、`libgtk-3-bin`、AT-SPI 与 Debian 的 `python3-gi`（请用 `/usr/bin/python3`；路径上的 `python3` 是不带 `gi` 的 uv 托管 CPython 3.12）、字体、LibreOffice、Pandoc、Graphviz 与 PlantUML；显示、VNC 与 Chromium 已安装但在首次使用时才启动。`env-gpu` 基于 `env-core`，增加 CUDA 运行时库；宿主机驱动库由容器运行时注入。辅助程序安装在 `/opt/cantilune/helper`，其 SHA-256 位于 `/opt/cantilune/helper.sha256`，辅助程序连接在就绪前会校验它。`env-core` 还把零依赖的 `egress-relay.mjs` 安装在 `/opt/cantilune/egress-relay.mjs`（`COPY --chmod=0555`，冒烟测试执行 `node --check`），`environment-docker` 将其作为第一个进程运行，把容器环回端口转发到出站服务的 Unix 套接字。大型语言栈不内置：它们来自共享 `/cache` 卷之上的 `uv` 或 `pixi` 锁文件。

**配方。** `images/<name>/recipe.json` 列出平台、`sourceDateEpoch`、`contextFiles`（Dockerfile 复制其内容的文件，哈希记入构建报告）、构建输入、冒烟测试工具与 `lazyServices`；Dockerfile 位于其旁。`lazyServices` 按启动顺序列出按需进程（`name`、`argv` 与 `settleMs`，即确认进程仍存活的等待时间）；只有 `env-gui` 声明了它们：显示、VNC 与 Chromium。目录会复制这些声明，`lazyServicesOf(image)` 按索引或平台引用作答，插件通过 `ctx.environments.registerLazyServiceSource()` 注册目录，使 `ensureGui()` 能启动它们。Chromium 条目带有容器参数 `--no-sandbox --disable-dev-shm-usage --disable-gpu`。每个 `FROM` 与 `COPY --from` 引用都以按摘要固定的构建参数传入：要么是 `images/base-pins.json` 中的第三方基础镜像，要么是目录中的父镜像。`apt` 从源日期对应的 Debian 快照安装，因此重建时看到相同的软件源。当某个固定项仍无摘要或父镜像尚未构建时，`parseRecipe` 与 `resolveRecipeInputs` 以 `IMAGE_NOT_PINNED` 失败。

**目录与可复现性。** `buildCatalogEntry` 是配方、Dockerfile 文本、已解析输入与构建报告的纯函数：相同输入得到相同条目与相同 SBOM 清单，构建日期由 `sourceDateEpoch` 推导，从不读取时钟。`recipeDigest` 以键排序的 JSON 对它们以及辅助程序源哈希（`images/` 之外每个已提交文件的 blob id 的摘要）和配方 `contextFiles` 中每个文件的 SHA-256（报告中记录）整体取哈希，因此改动固定项、Dockerfile、父镜像、辅助程序或中继都会改变条目。`images/images.json` 由 `images/reports/` 中已提交的构建报告推导；两者不一致时 `tests/reproducible-build.spec.ts` 失败，`DSH_IMAGES_WRITE=1` 会重写该文件。

**构建。** `REGISTRY=<host[:port][/namespace]> [PLATFORMS=linux/arm64] images/build.sh [name...]` 用 `docker buildx` 依次构建 `env-core`、`env-gui`、`env-gpu`。`REGISTRY` 必填且无默认值。每次构建以 `base-pins.json` 的带摘要参数接收基础镜像，以父镜像报告中的 `$REGISTRY/<repository>@<digest>` 接收父镜像，推送镜像，按平台运行 Syft，写入 `images/reports/<name>.json`，最后重新生成 `images/images.json`。`PLATFORMS` 把构建限定在本机可构建的平台；单平台构建推送的是单个镜像清单，因此其索引摘要等于平台摘要。辅助程序在 `env-core` 构建内由 `git archive HEAD`（构建上下文 `repo`）构建，因此 `images/` 之外的已跟踪文件必须已提交。脚本只需 bash、docker buildx、jq 与 syft，可在 macOS 与 Linux 运行。随附的 `images.json` 保存不含仓库的引用（`cantilune/<name>@sha256:...`），同样的摘要可用于任何仓库；部署的 `registry` 设置指明存放它们的仓库。

**缓存。** `cachePlan()` 返回一个卷，以及其挂载路径下的 `UV_CACHE_DIR` 与 `PIXI_CACHE_DIR`。镜像创建归 `agent` 用户所有的 `/cache`，因此新的命名卷可写。该卷的 `scope` 为 `'owner'`：`provision()` 时环境服务在其名称后追加所有者后缀，`environment-docker` 对每个最终名称挂载一个 Engine 卷，因此同一所有者的全部环境共享缓存，不同所有者互不共享。调用方把 `cachePlan().volume` 放进请求；目前没有绑定路径自动添加它。

<a id="measured-startup-time-and-idle-memory"></a>
## 实测启动时间与空闲内存

所有数据来自 2026-12-04 的同一台机器：Apple M5、macOS 27.2、Colima（Virtualization.Framework、aarch64、4 个 CPU、6 GiB）、Docker Engine 29.5.2 以及本地 `registry:2`。体积：压缩体积为已推送各层大小之和；未压缩体积为容器内 `du -sx /`。构建时间为联网的冷启动 `--no-cache` 构建（`env-core` 两次分别为 224 秒与 408 秒；`env-gui` 最终配方为 956 秒，更早的配方为 851 秒与 1413 秒；大部分时间是 `snapshot.debian.org` 下载与层导出）。启动为 `docker run -d` 到首次 `docker exec` 应答，镜像已在本地存储中。空闲内存为 5 秒无活动后的容器 cgroup `memory.current`（含页缓存）；所有运行时数据是最终镜像上冒烟运行的范围（`env-core` 五次，`env-gui` 两次），测量时机器还被其他任务共用，刚拉取镜像后的一次因页缓存读数更高。`tests/smoke.e2e.ts` 产出启动、空闲与服务数据，并在 `DSH_ENV_IMAGE_REGISTRY` 指向存放目录镜像的仓库时运行。

| 镜像 | 平台 | 压缩体积 | 未压缩体积 | 构建时间 | 启动 | 辅助程序就绪 | 空闲内存 | 按需服务启动（显示、VNC、浏览器） |
|---|---|---|---|---|---|---|---|---|
| `env-core` | `linux/arm64` | 192.7 MiB | 548 MiB | 224 到 408 秒 | 1077 到 4067 毫秒 | 未测量：这些镜像中的辅助程序是占位文件，因为尚无 Linux 辅助程序二进制 | 2 到 68 MiB | 不适用 |
| `env-gui` | `linux/arm64` | 858 MiB（比 `env-core` 多 666 MiB） | 2.22 GiB | 956 秒 | 810 到 2574 毫秒 | 未测量：占位辅助程序 | 2 到 94 MiB；三个服务全部运行时 96 到 260 MiB | 736 到 906 毫秒、1171 到 2416 毫秒、647 到 1295 毫秒；Chromium 在稳定等待时间后仍存活 |
| `env-core` | `linux/amd64` | 未测量：未在本机构建，Colima 虚拟机没有 amd64 仿真 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 不适用 |
| `env-gui` | `linux/amd64` | 未测量：未在本机构建，没有 amd64 仿真 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 |
| `env-gpu` | `linux/amd64` | 未测量：未在本机构建，没有 amd64 仿真，本机也没有 GPU | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 不适用 |

固定的摘要为 `env-core` `sha256:e77c003732075b60506c1427fed67f8713682fe011635879bff3a12be1701dc1` 与 `env-gui` `sha256:8603a063082e94b2d2606d0d0fc427c5f5790a95ed99d2f75eddec98ca71e942`，均为 `linux/arm64`。对 `env-core` 两次冷启动 `--no-cache` 构建得到相同的镜像摘要，这就是可复现性检查；两次运行的 SBOM 字节不同，因为 Syft 记录了创建时间，所以已提交的报告保存其中一次的哈希。`env-gui` 只用最终 Dockerfile 构建了一次，其可复现性未经检查。`env-gpu` 有配方与基础镜像固定项，但没有报告，因此不在目录中。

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

- **未使用 `environment_image` 存储域。** 目录是已提交的文件，因此没有域或表；若部署需要按部署保存的镜像记录，则需要修改 `environment` 包。
- **`env-gpu` 的 GPU 访问未经测试。** 配方复制 CUDA 运行时库；GPU 直通属于 `environment-docker`（S1-15），仅有本机冒烟。
- **缓存内容不做完整性校验。** `uv` 与 `pixi` 自行校验其下载内容；卷本身在同一所有者内被信任。
- **已固定镜像中的辅助程序是占位文件。** `HELPER_DIR/cantilune-helper` 是占位脚本，因为本仓库尚未构建 Linux 辅助程序二进制，所以摘要记录的是该占位文件，辅助程序就绪时间未测量。替换它会改变辅助程序哈希、`recipeDigest` 与全部摘要。
- **只构建了 `env-core` 与 `env-gui` 的 `linux/arm64`。** 本地引擎没有 amd64 仿真；`env-gpu` 与所有 `linux/amd64` 变体只有配方而无报告，默认 `platforms` 因此为 `[linux/arm64]`。
- **已固定的摘要构建到了一个已不存在的本地仓库。** 把同样的清单推送到部署仓库（例如 `docker buildx imagetools create`），或设置 `REGISTRY` 重建；只有辅助程序文件与固定的基础镜像都相同，重建才会复现这些摘要。
- **没有任何路径自动添加缓存卷。** 调用方或章程必须在环境请求中列出 `cachePlan().volume`；Apple container 提供方不共享所有者卷。
- **Chromium 以 `--no-sandbox` 运行。** 它自带的沙箱需要用户命名空间，而容器会去掉它；容器本身（只读根、无能力、`no-new-privileges`）就是沙箱，冒烟测试会启动它并确认其保持存活。
- **托管策略目录只在镜像内可写。** `env-gui` 为 `browser-use-env` 创建归 `agent` 所有的 `/etc/chromium/policies/managed`，按需 `browser` 服务使用配置目录 `/home/agent/.cache/gui-browser`，把 `/home/agent/.config/chromium` 留给 `browser-use-env`。只读根文件系统仍会阻止写入，因此提供方必须在该路径挂载可写卷或 tmpfs。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

同步测试把 `images.json` 与 `images/reports/*.json` 推导的内容比较。改变摘要的重建必须提交其新报告，`DSH_IMAGES_WRITE=1` 会重新生成 `images.json`。

</details>
