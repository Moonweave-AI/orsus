---
description: "环境镜像：env-core、env-gui、env-gpu 的多架构配方，带 MCP 服务器与证据钩子的 env-docparse-* 文档解析层，按摘要固定的目录、SBOM 清单与按所有者共享的缓存方案。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-images

[English](README.md) | 中文

## 概述

保存三个环境镜像（`orsus/env-core`、`orsus/env-gui`、`orsus/env-gpu`，各含 `linux/amd64` 与 `linux/arm64`）的构建配方，记录每个已构建镜像摘要及其 Syft SBOM 的目录 `images/images.json`，以及 `ctx.environmentImages`：Docker 与 Apple container 提供方用来解析镜像的、经过校验的只读 API。目录中不带 `sha256` 摘要的引用在加载时以 `IMAGE_NOT_PINNED` 失败。其上的四个层（`env-docparse-grobid`、`env-docparse-docling`、`env-docparse-mineru`、`env-docparse-olmocr`）通过同一个 MCP 服务器解析文档，插件把每份解析过的文档记为证据。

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
- name: '@moonweaveai/orsus-experimental-environment-images'
  config:
    catalogPath: /abs/path/to/packages/experimental/environment-images/images/images.json
    registry: ghcr.io/moonweave-ai        # or '' for local daemon images, or a private registry
    platforms: [linux/arm64]              # platforms every catalog image must provide
    # imageOverrides:                     # optional per-image digest-pinned custom/local builds
    #   env-gui: ghcr.io/team/orsus/env-gui@sha256:...
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `catalogPath` | 必填 | `images.json` 的绝对路径。SBOM 文件相对其所在目录读取，并按记录的 SHA-256 校验。 |
| `registry` | `''` | 拼在目录引用前的可配置 OCI 镜像仓库前缀，不带 URL 协议头、空白字符或首尾斜杠（例如 `ghcr.io/moonweave-ai` 或私有仓库）。为空时保持本地 `orsus/<name>@sha256:...`。代码中不硬编码任何仓库主机。 |
| `platforms` | `[linux/arm64]` | 每个目录镜像必须提供的平台；第一个是 `resolve()` 的默认平台。随附目录覆盖 `linux/arm64`；有多架构构建报告后再列出 `linux/amd64`，或通过 `imageOverrides` 提供按镜像覆盖。 |
| `imageOverrides` | `undefined` | 可选的按镜像名称到带摘要引用 `<repository>@sha256:<hex>` 的映射，优先于 `images.json` 用于本地或自定义构建（也支持解析尚未在 `images.json` 中构建的平台）。 |
| `cache.volumeName` | `cache` | 逻辑卷名；环境服务在创建时追加所有者后缀。 |
| `cache.mountPath` | `/cache` | 环境内的绝对挂载路径。 |
| `cache.uvDir`、`cache.pixiDir` | `uv`、`pixi` | 挂载点下分别供 `UV_CACHE_DIR` 与 `PIXI_CACHE_DIR` 使用的不同子目录。 |
| `documentParsing.serverName` | `docparse` | MCP 客户端插件给文档解析服务器起的名字。证据钩子同时匹配 MCP 服务器身份和 `mcp__<serverName>__parse_document`；名字由 1 到 32 个字母、数字、下划线或连字符组成，其他取值在加载时失败。 |

智能体计算机交付支持多种可配置来源：使用 `registry: ''` 或 `imageOverrides` 的本地容器运行时镜像、可配置的远程 OCI 镜像仓库（例如 `ghcr.io/moonweave-ai` 或团队私有仓库，始终按摘要固定），并与远程 SSH 提供方（`@moonweaveai/orsus-experimental-environment-ssh`）、云端计算机以及未来云服务器并存。未知键、相对的 `catalogPath`、格式错误的 `registry`（含 URL 协议头、空白或首尾斜杠）、空或重复的平台、未知或未固定的 `imageOverrides`、格式错误的缓存位置、未固定或占位摘要（重复字符、短十六进制循环或递增递减序列）、缺失、被改动或合成占位的（`Tool: orsus-image-catalog`）SBOM，以及缺少已配置平台的镜像，都会在加载时失败，且不注册任何内容。

**离线桌面镜像。** `imageOverrides` 优先，其次为显式配置的 `registry`。两者均未指定 GUI 来源时，随附目录中的 ARM64 GUI 使用[发行包固定的镜像](src/managed-gui.ts)，其中包含 `/opt/orsus/helper` 和 Chromium 策略。目录条目及其 SBOM 仍描述原始目录摘要。请以 `resolve().ref` 为准选择运行镜像。

受管 ARM64 桌面用 Xfce 的会话环境启动 Orsus Web。它通过 WebKitGTK 浏览网页，与终端共用网络代理。独立的 Chromium 服务继续提供 CDP。若代理无法核对目标域名，部分 Chromium 请求仍会失败。代理保留 TLS 与域名检查。浏览器临时保存网站数据。进程由容器隔离，此镜像内的 WebKitGTK 没有额外的 bubblewrap 沙箱。早期离线镜像保留原有服务，重新打开已保存的电脑不会启动缺失的浏览器。

每个版本为 `linux/amd64` 与 `linux/arm64` 构建 `env-gui`，发布两个归档，并在 `computer-image.json` 中固定它们（[computer-image.mjs](../../../apps/desktop/scripts/computer-image.mjs)）。引擎上没有 `orsus/env-gui` 镜像时，Docker 提供方下载与引擎平台相符的归档，核对大小和 SHA-256 后导入，并保留给下一台电脑使用。运行时无需镜像仓库。没有固定信息的开发环境把实际摘要写入 `imageOverrides`。

### 解析镜像

```ts
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-environment-images'

declare const ctx: Context

const image = ctx.environmentImages.resolve('env-core', 'linux/arm64')
const cache = ctx.environmentImages.cachePlan()
const spec = await ctx.environments.resolve({
  provider: 'docker',
  image: image.ref, // <registry>/orsus/env-core@sha256:<index digest>
  volumes: [cache.volume], // scope 'owner': one volume for every environment of the owner
})
// The provider also sets cache.env (UV_CACHE_DIR, PIXI_CACHE_DIR) in the container.
```

`ref` 指向多架构索引；`platformRef` 指向单平台清单。对尚未构建的镜像或不可用的平台，`resolve()` 抛出 `ENVIRONMENT_INPUT_INVALID`。

<a id="understand-the-implementation"></a>
## 理解实现

**镜像。** `env-core` 含辅助程序、shell 工具、git、ripgrep、Node 22、带 CPython 3.12 的 `uv` 以及 `pixi`。`env-gui` 基于 `env-core`，增加 Chromium、虚拟显示、VNC、带 D-Bus 的 Xfce 桌面、`xdotool`、ImageMagick、Thunar、`libgtk-3-bin`、AT-SPI 与 Debian 的 `python3-gi`（请用 `/usr/bin/python3`；路径上的 `python3` 是不带 `gi` 的 uv 托管 CPython 3.12）、字体、LibreOffice、Pandoc、Graphviz 与 PlantUML；显示、VNC 与 Chromium 已安装但在首次使用时才启动。`env-gpu` 基于 `env-core`，增加 CUDA 运行时库；宿主机驱动库由容器运行时注入。辅助程序安装在 `/opt/orsus/helper`，其 SHA-256 位于 `/opt/orsus/helper.sha256`，辅助程序连接在就绪前会校验它。`env-core` 还把零依赖的 `egress-relay.mjs` 安装在 `/opt/orsus/egress-relay.mjs`（`COPY --chmod=0555`，冒烟测试执行 `node --check`），`environment-docker` 运行它，把容器环回端口转发到出站服务：作为第一个进程经挂载的 Unix 套接字转发，或在 `--tunnel` 模式下于 Engine exec 中运行，把每个连接作为其 stdio 上的帧传输。中继与 Host 隧道各自保留一份帧格式，测试用真实中继对照 Host 一侧。大型语言栈不内置：它们来自共享 `/cache` 卷之上的 `uv` 或 `pixi` 锁文件。

**配方。** `images/<name>/recipe.json` 列出平台、`sourceDateEpoch`、`contextFiles`（Dockerfile 复制其内容的文件，哈希记入构建报告）、构建输入、冒烟测试工具与 `lazyServices`；Dockerfile 位于其旁。`lazyServices` 按启动顺序列出按需进程（`name`、`argv` 与 `settleMs`，即确认进程仍存活的等待时间）；`env-gui` 及其文档解析层声明了显示、VNC 与 Chromium。目录会复制这些声明，`lazyServicesOf(image)` 按索引或平台引用作答，插件通过 `ctx.environments.registerLazyServiceSource()` 注册目录，使 `ensureGui()` 能启动它们。D-Bus、Xfce 与 Chromium 通过 `env` 以 `HOME=/tmp` 启动，使会话文件可写，同时保持容器根目录与 `/home/agent` 只读。D-Bus 与 Xfce 共用 `/tmp/gui-desktop` 下的 `XDG_CONFIG_HOME`、`XDG_CACHE_HOME` 与 `XDG_DATA_HOME`，D-Bus 激活的辅助进程也继承这些变量。Chromium 带有 `--no-sandbox --disable-dev-shm-usage --disable-gpu`；其配置档案与配置位于 `/workspace/.chromium-profile` 下，缓存与应用数据使用 `/tmp/gui-browser`。按需服务通过 `argv` 携带这些变量。每个 `FROM` 与 `COPY --from` 引用都以按摘要固定的构建参数传入：要么是 `images/base-pins.json` 中的第三方基础镜像，要么是目录中的父镜像。`apt` 从源日期对应的 Debian 快照安装，因此重建时看到相同的软件源。当某个固定项仍无摘要或父镜像尚未构建时，`parseRecipe` 与 `resolveRecipeInputs` 以 `IMAGE_NOT_PINNED` 失败。

**目录与可复现性。** `buildCatalogEntry` 是配方、Dockerfile 文本、已解析输入与构建报告的纯函数：相同输入得到相同条目与相同 SBOM 清单，构建日期由 `sourceDateEpoch` 推导，从不读取时钟。`recipeDigest` 以键排序的 JSON 对它们以及辅助程序源哈希（`images/` 之外每个已提交文件的 blob id 的摘要）和配方 `contextFiles` 中每个文件的 SHA-256（报告中记录）整体取哈希，因此改动固定项、Dockerfile、父镜像、辅助程序或中继都会改变条目。`images/images.json` 由 `images/reports/` 中已提交的构建报告推导；两者不一致时 `tests/reproducible-build.spec.ts` 失败，`ORSUS_IMAGES_WRITE=1` 会重写该文件。

**构建。** `REGISTRY=<host[:port][/namespace]> [PLATFORMS=linux/arm64] images/build.sh [name...]` 用 `docker buildx` 依次构建 `env-core`、`env-gui`、`env-gpu`。`REGISTRY` 必填且无默认值；可选的 `BUILD_REGISTRY`、`BUILDX_BUILDER`、`SERIAL_PLATFORMS=1` 与 `PRUNE_BUILDKIT_BETWEEN_PLATFORMS=1` 用于资源受限主机与桥接网络构建器。每次构建以 `base-pins.json` 的带摘要参数接收基础镜像，以父镜像报告中的 `$BUILD_REGISTRY/<repository>@<digest>` 接收父镜像，推送镜像，按平台运行 Syft，写入 `images/reports/<name>.json`，最后重新生成 `images/images.json`。`PLATFORMS` 把构建限定在本机可构建的平台；单平台构建推送的是单个镜像清单，因此其索引摘要等于平台摘要。辅助程序在 `env-core` 构建内由 `git archive HEAD`（构建上下文 `repo`，排除 `images/` 与非工作区的 `memory-system/`）构建，因此 `images/` 之外的已跟踪文件必须已提交。脚本只需 bash、docker buildx、jq 与 syft，可在 macOS 与 Linux 运行。在 CI 中，`.github/workflows/environment-images.yml` 在原生 `ubuntu-24.04`（`linux/amd64`）与 `ubuntu-24.04-arm`（`linux/arm64`）上不使用 QEMU 分别构建清单，用 `imagetools create` 合并多架构索引、运行 Syft，并在构建出的 `env-gui` 镜像上执行 `real-container-workstation-e2e.spec.ts`。随附的 `images.json` 保存不含仓库的引用（`orsus/<name>@sha256:...`），同样的摘要可用于任何仓库；部署的 `registry` 设置指明存放它们的仓库。

**缓存。** `cachePlan()` 返回一个卷，以及其挂载路径下的 `UV_CACHE_DIR` 与 `PIXI_CACHE_DIR`。镜像创建归 `agent` 用户所有的 `/cache`，因此新的命名卷可写。该卷的 `scope` 为 `'owner'`：`provision()` 时环境服务在其名称后追加所有者后缀，`environment-docker` 对每个最终名称挂载一个 Engine 卷，因此同一所有者的全部环境共享缓存，不同所有者互不共享。调用方把 `cachePlan().volume` 放进请求；目前没有绑定路径自动添加它。

**文档解析层。** `env-docparse-grobid`、`env-docparse-docling`、`env-docparse-mineru` 构建在 `env-gui` 之上；`env-docparse-olmocr` 构建在 `env-gpu` 之上，只列出 `linux/amd64`。它们共用构建上下文 `images/docparse/`（命名上下文 `docparse`，由 `build.sh` 传入）：零依赖的 MCP 服务器 `docparse-mcp-server.mjs` 和每个引擎一个适配器。服务器通过 stdio 以 MCP 协议 `2026-07-28` 提供一个工具 `parse_document({ path, engine? })`。每个请求先取得并发名额，再暂存输入。服务器对暂存的字节计算哈希，在独立进程组中运行引擎适配器，校验产出并原子地发布到新的 `<outputRoot>/<sha256>/<engine>/<run>/`（默认根目录为 `/workspace/parsed`）。重复解析后，先前返回的路径仍可读取。每次解析都有一个 `manifest.json`，记录每个产出文件的 SHA-256 与大小：`document.md`（引擎能产出时含 `$...$` 与 `$$...$$` LaTeX 的 Markdown）、`figures/`（裁剪的图片）、`tables/table-NNNN.csv`，以及 `references.json`（参考文献与引用上下文，来自 GROBID）。每个镜像中的 `/opt/orsus/docparse/docparse.json` 设定限制（输入大小、文件数、并发、各引擎超时），在服务器启动时校验；取消和超时时，服务器向适配器及其进程组发出信号。引擎失败时返回错误码和服务器定义的消息。工具结果不会包含适配器诊断或意外文件名。容器运行时不获取任何内容：Python 层从带哈希固定的锁文件（`images/docparse/<engine>.requirements.lock`，由 uv 0.13.9 从 `<engine>.requirements.in` 编译：`docling==2.156.0`、`mineru[pipeline]==2.7.6`、`olmocr[gpu]==0.4.27`）安装，在构建时按固定修订下载模型，并设置 `HF_HUB_OFFLINE=1`；GROBID 层从按摘要固定的 `grobid/grobid:0.9.1-crf` 索引（`base-pins.json` 中的 `grobid-crf`）复制 GROBID 0.9.1（CRF 模型）及其 JDK。

**GROBID 层与验收门禁策略。** GROBID 以元数据、引用与 TEI 为优先：它读取 PDF 文本层且不做 OCR（因此扫描页以 `NO_TEXT_LAYER` 失败），并且不输出 LaTeX（公式在 `document.md` 中保持纯文本）。基于这一能力划分，`tests/docparse.e2e.ts` 按引擎执行 `tests/support/paper-acceptance.ts` 中的对应门禁：支持结构化数学的解析器（`docling`、`mineru` 与 `olmocr`）必须通过 `checkPaperMath`，要求在围栏代码块（反引号或波浪号围栏）与行内代码段之外产出渲染后的块级（`$$...$$`）和行内（`$...$`）LaTeX 公式，使包含 `$` 或 `\(` 的代码示例绝不被误判为公式；而 `grobid` 必须通过 `checkGrobidPaper`，严格校验 TEI 头部元数据（一级标题、作者、摘要）、编号章节标题、纯文本公式保留、清单中的 `references.json`、结构化参考文献字段以及关联的正文引用（`refId`、标记、上下文、章节），并配合 `checkPaperTables` 校验 CSV 表格提取。在 Linux 上，`docparse-mcp-server.mjs` 在适配器退出后检查 `/proc/<pid>/stat`，避免被非回收容器 PID 1 收养的僵尸进程触发误报，同时仍会终止并拒绝存活的泄漏子进程。GROBID 的 `pdfalto` 可执行文件需要 glibc 2.38，而 `env-gui` 是 Debian bookworm（glibc 2.36）；本层把 Ubuntu 24.04 的加载器和 `pdfalto` 所链接的那几个库复制到 `/opt/grobid/compat`，并通过 `pdfalto-wrapper.sh` 启动它，所以本层不需要包管理器。GROBID 每次调用都在回环端口 `8070` 与 `8071` 上启动，堆为 2048 MiB，上传文件写在 `/tmp/grobid`（`grobid-home/tmp` 是指向它的链接，因此根文件系统保持只读），调用结束时停止。

**文档证据。** 挂载 `ctx.evidence` 后，工具运行时检查实际执行的解析工具的 MCP 身份，并在执行后策略运行前等待 `ctx.evidence.addSource({ kind: 'file', locator: <输入路径>, contentHash: <sha256> })` 完成。后续策略即使阻止结果，已提交的来源仍保留在账本中。服务器对实际解析的字节计算哈希。账本按类型、定位符与哈希给来源编址，因此同一份文档解析两次或由两个引擎解析只算一个来源。校验或写入账本失败时，工具执行阶段返回 `DOCUMENT_EVIDENCE_FAILED`。此时解析器可能已发布产出文件。

<a id="measured-startup-time-and-idle-memory"></a>
## 实测启动时间与空闲内存

所有数据来自 2026-12-04 的同一台机器：Apple M5、macOS 27.2、Colima（Virtualization.Framework、aarch64、4 个 CPU、6 GiB）、Docker Engine 29.5.2 以及本地 `registry:2`。体积：压缩体积为已推送各层大小之和；未压缩体积为容器内 `du -sx /`。构建时间为联网的冷启动 `--no-cache` 构建（`env-core` 为 714 秒，Debian 软件包层来自构建器缓存，辅助程序阶段（`pnpm install`、辅助程序打包、为可执行文件下载 Node 24）重新构建，约占 600 秒；`env-gui` 在辅助程序加入 `stream-bridge` 模式后的重建为 304 秒，软件包层来自构建器缓存（首次构建的 753 秒中该层为重新构建）；大部分时间是网络下载与层导出）。启动为 `docker run -d` 到首次 `docker exec` 应答，镜像已在本地存储中。空闲内存为 5 秒无活动后的容器 cgroup `memory.current`（含页缓存）；所有运行时数据是最终镜像上冒烟运行的范围（两次；第一次 `env-gui` 运行拉取了镜像，其 105 秒不计入启动时间），测量时机器还被其他任务共用，刚拉取镜像后的一次因页缓存读数更高。辅助程序就绪为 `environment-docker` 的 `tests/engine.e2e.ts` 中从 `lease()` 到握手完成的时间（容器启动、经 `exec-stdio` 启动辅助程序、摘要校验；三次，前两次辅助程序可执行文件为冷状态）。该测试同时验证辅助程序并通过它列出目录。`tests/smoke.e2e.ts` 产出启动、空闲与服务数据，并在 `ORSUS_ENV_IMAGE_REGISTRY` 指向存放目录镜像的仓库时运行。

| 镜像 | 平台 | 压缩体积 | 未压缩体积 | 构建时间 | 启动 | 辅助程序就绪 | 空闲内存 | 按需服务启动（显示、VNC、浏览器） |
|---|---|---|---|---|---|---|---|---|
| `env-core` | `linux/arm64` | 237.8 MiB | 675.6 MiB | 714 秒 | 460 到 1356 毫秒 | 2843 到 12905 毫秒 | 2 到 84 MiB | 不适用 |
| `env-gui` | `linux/arm64` | 903.3 MiB（比 `env-core` 多 665.5 MiB） | 2.35 GiB | 304 秒 | 498 毫秒 | 未测量：只有 `env-core` 走过辅助程序握手 | 2 到 13 MiB；三个服务全部运行时 129 到 186 MiB | 265 到 685 毫秒、189 到 363 毫秒、314 到 388 毫秒；Chromium 在稳定等待时间后仍存活 |
| `env-docparse-grobid` | `linux/arm64` | 1.31 GiB（比 `env-gui` 多 440.6 MiB） | 3.31 GiB | 101 秒（父层已缓存） | 710 毫秒 | 未测量 | 83 MiB；三个服务全部运行时 346 MiB | 517 毫秒、372 毫秒、1401 毫秒 |
| `env-core` | `linux/amd64` | 未测量：未在本机构建，Colima 虚拟机没有 amd64 仿真 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 不适用 |
| `env-gui` | `linux/amd64` | 未测量：未在本机构建，没有 amd64 仿真 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 |
| `env-gpu` | `linux/amd64` | 未测量：未在本机构建，没有 amd64 仿真，本机也没有 GPU | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 不适用 |
| `env-docparse-docling`、`env-docparse-mineru`、`env-docparse-olmocr`，以及 `linux/amd64` 的 `env-docparse-grobid` | `linux/arm64`、`linux/amd64` | 未测量：未构建，见已知限制 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 | 未测量：未构建 |

上述测量使用的目录摘要为 `env-core` `sha256:13cc8607cfd7607c3c8686229ce78902c24d6352468cbc3d3bb218077632879b` 与 `env-gui` `sha256:403146e8e67f02f15bbba4af80d436a75f2d2aa73c699c2a780ec749e392e3bc`，均为 `linux/arm64`。对使用占位辅助程序文件的 `env-core` 两次冷启动 `--no-cache` 构建得到相同的镜像摘要；上述摘要包含由源码构建的真实辅助程序，各只构建了一次，其可复现性未经检查。两次运行的 SBOM 字节不同，因为 Syft 记录了创建时间，所以已提交的报告保存其中一次的哈希。`env-gpu` 有配方与基础镜像固定项，但没有报告，因此不在目录中。上文的体积、启动、空闲内存与辅助程序就绪数据，测自中继获得隧道模式之前固定的镜像；该模式只改动一个脚本（`egress-relay.mjs`，约 17 KiB），不增加镜像层。固定的摘要还包含 `env-core` 中的终端冒烟与 scholar 包文件以及 `env-gui` 中固化的 Chromium 策略；对它们未重新测量上述数据（本次重建耗时：`env-core` 445 秒，其软件包层来自构建缓存；`env-gui` 222 秒，其软件包层重新构建）。

`env-docparse-grobid` 的数据来自同一台机器，日期为 2026-12-05。其固定摘要为 `sha256:d06f519ac8946bb90aa43faf90c88cc99cd72e7b52dbcc5cb954179865bb3aa3`（`linux/arm64`，基于当前 `docparse-mcp-server.mjs` 与 `grobid-adapter.mjs` 重建）。该镜像压缩后共 1,409,533,029 字节、26 层，其中 `env-gui` 的 20 层为 947,521,515 字节，因此本层新增 462,011,514 字节（440.6 MiB）；它复制内容的上游 `grobid/grobid:0.9.1-crf` 镜像压缩后约 506 MB，只在构建时读取。未压缩时 `/opt/grobid` 为 823 MiB，`/opt/java` 为 158 MiB。`tests/smoke.e2e.ts` 与 `tests/docparse.e2e.ts` 均已在此固定镜像上通过（共享机器负载下原生数字与扫描夹具端到端共 175.9 秒，每次调用启动一次 JVM，容器使用 `--network none`、只读根文件系统和 4 GiB 限制）；GROBID 在默认堆下常驻约 3 GiB，所以本层把堆设为 2048 MiB。冒烟测试测的是空闲容器，不是一次解析。Docling、MinerU 与 olmOCR 层没有构建，因此没有它们的体积实测值。

<a id="further-exploration"></a>
## 延伸阅读

- [环境包](../environment/README.zh.md)：`ctx.environments`、`ImageRef` 以及在创建时应用的 `IMAGE_NOT_PINNED` 规则。
- [SSH 环境提供方](../environment-ssh/README.zh.md)：绑定主机而非镜像的提供方。
- [智能体环境设计](../../../.agents/notes/proposed/architecture/2026-12-03-agent-environments.zh.md)：本包背后的镜像与缓存决策。
- [证据账本](../evidence/README.zh.md)：文档钩子所依赖的 `ctx.evidence.addSource()`、来源编址与 `agentPathPrefixes`。

<a id="model-experience"></a>
## 模型体验

### 环境镜像

#### 模型看到什么

本包不注册提示文本或工具模式。模型只通过现有 shell 与文件工具使用已绑定镜像中安装的工具（`git`、`rg`、`node`、`uv`、`pixi`，以及 `env-gui` 中的浏览器与文档工具）。

#### Token 影响

无直接 token 影响。

#### KV Cache 影响

本包不追加或修改任何模型可见消息，因此已有的提示前缀仍可复用。

### 文档解析层

#### 模型看到什么

MCP 客户端插件把服务器的工具命名为 `mcp__<serverName>__parse_document`（默认 `mcp__docparse__parse_document`），带一个必填参数 `path`（`/workspace` 内的绝对路径）和一个可选参数 `engine`，取值限于该镜像的引擎。工具描述列出这些引擎及其文件类型与限制，说明输出位置，并把文档文本标为不可信内容。结果是一个 JSON 文本块：引擎与版本、输入路径、名称、SHA-256 与大小，以及输出目录、`document.md` 与 `manifest.json` 的路径，还有图、表、参考文献与引用的数量。模型根据返回的路径，通过普通文件工具读取 `document.md` 及已生成的表格 CSV 文件或 `references.json`。调用失败时返回错误码和一条不含主机路径的简短消息。本包自身不注册工具模式，也不注册提示文本。

#### Token 影响

MCP 服务器连接期间，一个工具的模式与描述计入请求，含一个引擎时约 250 个 token（按每 token 四个字符估算 974 个字符的 `tools/list` 条目），每多一个引擎约多 60 个。一次调用追加一个约 180 个 token 的 JSON 结果；只有模型读取时，解析出的文本才进入上下文。

#### KV Cache 影响

工具列表由镜像固定，因此服务器不变时请求前缀可复用。每个结果追加在已有历史之后。证据写入失败会显示在工具结果中。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **未使用 `environment_image` 存储域。** 目录是已提交的文件，因此没有域或表；若部署需要按部署保存的镜像记录，则需要修改 `environment` 包。
- **`env-gpu` 的 GPU 访问未经测试。** 配方复制 CUDA 运行时库；GPU 直通属于 `environment-docker`（S1-15），仅有本机冒烟。
- **缓存内容不做完整性校验。** `uv` 与 `pixi` 自行校验其下载内容；卷本身在同一所有者内被信任。
- **辅助程序构建会下载 Node 24 可执行文件。** `scripts/build-exe-for-ssh-helper.ts`（pkg SEA）从 nodejs.org 获取 `node-v24.x-linux-<arch>.tar.gz` 并对照已发布校验和检查，因此辅助程序字节由构建工具选定的 Node 版本固定，而不是由 `base-pins.json` 中的摘要固定；辅助程序哈希记录在镜像中，镜像摘要记录在报告中。
- **只构建了 `env-core`、`env-gui` 与 `env-docparse-grobid` 的 `linux/arm64`。** 本地引擎没有 amd64 仿真；`env-gpu` 与所有 `linux/amd64` 变体只有配方而无报告，默认 `platforms` 因此为 `[linux/arm64]`。
- **已固定的摘要构建到了一个已不存在的本地仓库。** 把同样的清单推送到部署仓库（例如 `docker buildx imagetools create`），或设置 `REGISTRY` 重建；只有辅助程序文件与固定的基础镜像都相同，重建才会复现这些摘要。
- **没有任何路径自动添加缓存卷。** 调用方或章程必须在环境请求中列出 `cachePlan().volume`；Apple container 提供方不共享所有者卷。
- **Chromium 以 `--no-sandbox` 运行。** 它自带的沙箱需要用户命名空间，而容器会去掉它；容器本身（只读根、无能力、`no-new-privileges`）就是沙箱，冒烟测试会启动它并确认其保持存活。
- **托管 Chromium 策略固定在镜像内。** `env-gui` 把 `chromium-policy.json` 复制到 `/etc/chromium/policies/managed/orsus-profile.json`，归 root 所有且只读，冒烟工具在 `agent` 可写它时令构建失败。`browser-use-env` 只读取并检查该文件，因此修改策略意味着重建镜像；该文件必须包含 `browser-use-env` 的 `PROFILE_POLICY` 以及 `EncryptedClientHelloEnabled: false`（有测试比较二者）。缺少后者时，Chromium 会在每个 HTTPS 连接中发送加密的服务器名称字段，而出站代理会拒绝这类连接。`browser-use-env` 把配置保存在 `/workspace/.chromium-profile`，需要工作区卷。
- **`env-core` 附带 scholar MCP 包的副本。** `images/env-core/scholar-mcp-server.mjs` 是构建时的 `packages/experimental/scholar/lib/mcp-server.js`，安装为 `/opt/orsus/scholar-mcp-server.mjs`；scholar 包变化时需刷新该副本并重建。冒烟工具对其运行 `node --check`。含有未处理装饰器的包无法被普通 Node 解析，会使该检查失败；该包必须构建为可解析。
- **`env-core` 带有终端冒烟检查。** `helper-terminal-smoke.mjs` 通过一条伪终端命令驱动 `/opt/orsus/helper`；打包的 node-pty 插件无法加载时它会失败。helper 从其旁边的 `native/node-pty/pty.node` 加载该插件，因为单文件可执行包默认把它解压到 `$HOME/.cache`，而只读主目录会拒绝写入。
- **GUI 服务需要可写的 `/tmp` 与 `/workspace` 挂载。** `/tmp` 中的会话文件与桌面设置随容器结束；`/workspace/.chromium-profile` 中的 Chromium Cookie 与设置遵循工作区卷的生命周期。
- **Docling、MinerU 与 olmOCR 层只有定义、没有构建，且只有 GROBID 层有 e2e 结果。** 构建 GROBID 层的 Colima 虚拟机磁盘已满，而 Docling 与 MinerU 的 CPU 版 PyTorch 加上版面、表格、公式与 OCR 模型，远超所有者为这台机器设定的 1 GB 上限，所以只有它们的配方、锁文件、服务器配置与单元测试；适配器 `docling-adapter.py`、`mineru-adapter.py` 与 `olmocr-adapter.py` 只编译过，从未对真实引擎运行。`ORSUS_DOCPARSE_E2E_ENGINES` 指名它们（默认 `grobid`）且 `ORSUS_ENV_IMAGE_REGISTRY` 提供镜像时，`tests/docparse.e2e.ts` 会运行它们；olmOCR 还需要 NVIDIA GPU，其配方只列出 `linux/amd64`。它们的目录条目只在存在构建报告后才出现。`env-docparse-grobid` 已重建并固定到当前解析服务器（`sha256:d06f519ac8946bb90aa43faf90c88cc99cd72e7b52dbcc5cb954179865bb3aa3`）。
- **MinerU 固定为 2.7.6，而不是 4.x。** MinerU 4.x 是另一个产品（带守护进程与远程层级的文档中心）；带 `pipeline` 额外依赖的 2.7.6 才是符合本层离线、单进程设计的本地引擎。
- **GROBID 层需要复制来的 Ubuntu 库才能在 `env-gui` 的 glibc 上运行 `pdfalto`。** `/opt/grobid/compat` 中的加载器与库对应上游镜像的 `linux/arm64` 构建；新的 GROBID 版本需要重新检查其 `ldd` 列表。GROBID 每次调用都重启（约 20 秒）并占用约 2 GiB 堆，因此应在至少 4 GiB 内存的环境中运行。
- **内容哈希在环境内部计算。** 服务器对其复制的字节计算哈希，证据钩子信任该值，因为服务器属于按摘要固定的镜像；钩子无法在主机上重新读取该文件。账本记录智能体看到的路径，且只接受 `agentPathPrefixes`（默认 `/workspace`）之下的路径，所以把工作区挂载到别处的环境需要修改该设置。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

同步测试把 `images.json` 与 `images/reports/*.json` 推导的内容比较。改变摘要的重建必须提交其新报告，`ORSUS_IMAGES_WRITE=1` 会重新生成 `images.json`。按需启用的 `tests/smoke.e2e.ts` 保持 `/home/agent` 只读，检查按需服务存活以及 VNC/CDP 连接，并在结束时删除其容器。设置 `ORSUS_ENV_IMAGE_REGISTRY` 可使用目录摘要，设置 `ORSUS_IMAGE_SMOKE_LOCAL=1` 可使用已有的 `<repository>:local` 镜像。

</details>
