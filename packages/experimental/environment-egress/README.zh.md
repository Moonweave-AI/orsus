---
description: "面向隔离环境的宿主机反向代理凭据网关（含带凭据的 git 远端）、无 TLS 拦截的 SNI/DNS 正向代理、出站策略与审计流。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-egress

[English](README.md) | 中文

## 概述

让隔离的智能体环境调用获批的 HTTPS API、通过 HTTPS 运行 `git` 并访问允许的主机，而环境内不持有凭据值，也不需要拦截 TLS 的 CA。按环境的凭据网关仅在宿主机到上游的跳上注入密钥，正向代理与 DNS 转发器强制执行 `balanced`、`strict` 或 `disabled` 姿态，并支持即时生效的已审批放宽与污染后切回 `strict`。每条决策都会发往 `egress/audit`。所有监听器都是按环境目录中的 Unix 套接字，提供方把该目录挂载进环境，由容器内的环回中继转发，因此不会打开任何宿主机或网桥端口。任何需要出站访问的环境都可选用本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当隔离的智能体环境（`environment-docker` 或后续虚拟机/容器提供方）需要出站网络访问或带鉴权的 API 与 `git` 操作，同时要求密钥严格留在宿主机且环境内不安装任何中间人根 CA 时，选择本包。加载本插件前需先挂载 `@moonweaveai/orsus-storage-domain` 与 `ctx.credentials` 提供方。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-environment-egress'
  config:
    posture: balanced
    services:
      openai:
        upstream: https://api.openai.com/v1
        credentialRef: OPENAI_API_KEY
        inject:
          kind: header
          name: Authorization
          prefix: 'Bearer '
        allowedAgents:
          - resident:researcher-1
    gitServices:
      github:
        host: github.com
        credentialRef: GITHUB_TOKEN
        allowedAgents:
          - resident:researcher-1
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `posture` | `'balanced'` | `resolve()` 填充的基础出站姿态（`'balanced'`、`'strict'` 或 `'disabled'`）；受污染轮次始终强制使用 `'strict'`。 |
| `socketRoot`、`containerSocketDirectory` | `$XDG_RUNTIME_DIR` 或按 UID 隔离的 tmpdir、`'/run/orsus-egress'` | 存放每个环境一个套接字目录的宿主机私有目录，以及该目录在容器内的只读挂载路径。在 Windows 上，宿主机目录是 `C:\Users\name\egress` 这样的盘符路径。 |
| `gatewayHostname`、`containerGatewayPort` | `'gateway.orsus.internal'`、`8123` | 在环境 `/etc/hosts` 中映射到 `127.0.0.1` 的名称，以及中继提供凭据网关与 git 远端的环回 TCP 端口。 |
| `containerProxyPort` | `3128` | 中继提供正向代理的环回 TCP 端口；写入 `HTTP_PROXY` 与 `HTTPS_PROXY`。 |
| `dnsForwarderEnabled`、`containerDnsPort`、`dnsTtlSeconds` | `true`、`5353`、`5` | 按环境 DNS 转发器：对策略拒绝的域名返回 `REFUSED`；中继提供它的环回 UDP 端口；应答 TTL。 |
| `dnsMaxMessageBytes`、`dnsMaxPendingBytes`、`dnsMaxInFlightPerSocket`、`dnsMaxConnections` | `4096`、`65536`、`64`、`64` | 经校验的 DNS 流上限：单条 RFC 1035 帧最大字节数、单套接字待处理与写出缓冲上限、单套接字并发查询上限及并发连接上限。 |
| `strictAllowDomains`、`balancedAllowDomains`、`balancedWriteDomains`、`denyDomains` | 包源/学术默认列表、`[]`、`[]` | 经校验的精确或 `*.` 域名列表；显式拒绝规则始终优先于允许列表。 |
| `balancedAllowGeneralHttpRead`、`allowedPorts` | `true`、`[80, 443]` | 控制未受污染 `balanced` 姿态下的普通 HTTP 读取（`GET`、`HEAD` 与 `OPTIONS`）以及允许的 TCP 目标端口。 |
| `balancedAllowGeneralHttps` | `true` | 允许未受污染的 `balanced` 姿态通过 HTTPS 访问所有公网网站，并在智能体看过屏幕或网页后仍保持 `balanced`。设为 `false` 时只放行列出的名称，看过这类内容后切换为 `strict`。 |
| `proxyNameCheckMs` | `400` | 在把未列出的名称交给宿主代理之前，等待本机自行查询该名称的最长时间。 |
| `upstreamTimeoutMs`、`handshakeTimeoutMs`、`maxClientHelloBytes`、`maxGatewayBodyBytes`、`maxAuditEntries` | `30000`、`10000`、`16384`、`16777216`、`10000` | 经校验的超时、解析缓冲区上限、请求体上限与内存审计环形缓冲区容量。 |
| `deniedBodyDrainBytes`、`deniedBodyDrainTimeoutMs` | `1048576`、`2000` | 发送带类型错误之前读取被拒绝请求体的字节与时间上限；超出任一上限即关闭连接，不再读取其余请求体。 |
| `upstreamCaPems` | `[]` | 网关上游额外信任的 PEM 证书（例如私有 CA）；系统根证书仍然受信。 |
| `services`、`gitServices` | `{}` | 已配置的 HTTPS 反向代理服务与 git 远端，均以 `/<name>/…` 提供并带按智能体授权列表。git 远端可设置 `pathPrefix`、`username` 与 `allowWhenTainted`，服务可设置 `allowWriteWhenTainted`。 |

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-experimental-environment-egress)列出全部可接受字段。未知配置键、非 `https:` 网关上游、URL 内嵌凭据、非法域名模式、重复的 git `(host, pathPrefix)`、与服务同名的 git 远端、非法证书、非法 `CredentialRef` 名称、超出 Unix 套接字路径长度的 `socketRoot`、与 `/workspace`、`/opt/orsus` 或 `/run/orsus-helper` 冲突的 `containerSocketDirectory`、含 `=` 的 git `pathPrefix`、超出 `1024`-`65535` 或重复的中继端口（`containerProxyPort`、`containerDnsPort`、`containerGatewayPort`）、超出 `1`-`65535` 的 `allowedPorts` 条目以及越界数值在加载时即失败，不会注册任何服务。

### 挂载环境与实时更新策略

`ctx.egress.attach()` 的请求与结果字段与 `@moonweaveai/orsus-experimental-environment-docker` 的 `EgressSeam` 相同，提供方可将 `ctx.egress` 作为该接缝传入。对同一环境再次挂载只能收窄其已存储的策略；来自不同主体的请求会替换策略并丢弃先前的授权。`agentId` 与每个 `allowedAgents` 条目采用主体格式 `<owner.kind>:<owner.id>`，例如 `resident:researcher-1`。结果包含指向中继目标的 `env` 条目、套接字目录的只读 `mounts` 条目、`extraHosts`、`relays`（提供方必须在环境内提供的环回端口），以及 `connect(socket)`，它为无法挂载该目录的提供方打开一个中继套接字的 Host 连接（参见 `environment-docker`）。启动失败会释放全部套接字并以 `EGRESS_UPSTREAM_ERROR` 失败。`release()` 删除套接字，并在没有后继挂载使用该目录且出站服务尚未卸载时删除目录。

```ts
import type { Context } from '@moonweaveai/cordis'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-environment-egress'

declare const ctx: Context

const environmentId = EnvironmentId('env-research-1')
const attachment = await ctx.egress.attach({
  environmentId,
  networkName: 'orsus-net-1',
  policy: { posture: 'balanced' },
  agentId: 'resident:researcher-1',
})

const current = ctx.egress.getPolicy(environmentId)
if (current !== undefined) {
  await ctx.egress.widenPolicy(environmentId, current.revision, {
    allowDomains: ['partner-api.example.com'],
    approvedBy: { kind: 'human', id: 'owner' },
  })
}

ctx.egress.setTainted(environmentId, true, 'untrusted web page')
await attachment.release()
```

`networkStatus()` 报告本机如何上网或为何无法上网，`setVpnConsent(allowed)` 保存或撤回 VPN 许可，`hostProxy(url)` 返回宿主会使用的代理。

<a id="understand-the-implementation"></a>
## 理解实现

**Host 路由。** 转发代理检查[解析器](https://nodejs.org/api/dns.html#dnslookuphostname-options-callback)返回的每个地址，并固定连接获准的地址。显式设置的 `HTTP_PROXY`、`HTTPS_PROXY` 或 `ALL_PROXY` 优先。否则在每条新连接前读取 macOS、Windows 或 GNOME 的系统设置，因此代理或 VPN 的开启、关闭和更改无需重启即可生效。HTTP(S) 和 SOCKS5 代理收到公网域名并自行解析，因此本网络中缓慢或被污染的 DNS 服务器不会让网站无法访问；地址字面量按原样传递。未列出的名称若在本机查到私有、回环或链路本地地址，会在交给代理之前被拒绝。PAC 文件只读取、不执行：其中列出的代理全部相同时才使用，否则报告为不支持。代理凭据只留在 Host，且要求 HTTPS 或回环地址。代理失败时不会改为直连。`networkStatus()` 报告 `direct`、`proxy`、`vpn` 或带原因的 `none`；它只连接代理端口。Tailscale 和 NetBird 路由不授予私有地址访问权限。

**只有代理认识的名称。** 在某些公司或国家防火墙之后，本机查不到公网名称。当查询失败且正在使用 HTTP 或 SOCKS 代理时，公网名称会发给代理，此时 Host 无法检查该名称指向哪里。`localhost`、`.local`、`.internal`、`.lan`、`.home.arpa`、单标签名称和地址字面量永远不会发出。

**VPN 虚假地址。** 处于 “fake IP” 模式的 VPN 用 `198.18.0.0/15` 内的地址回答所有域名。所有回答都落在该范围内的公网域名会被允许，该地址最终到达哪个网站由 VPN 决定：Host 无法核对真实目的地。`setVpnConsent(allowed)` 仍按本机保存选择（`egress_host` 域），但连接不依赖它。地址字面量、混合回答以及私有、回环和链路本地范围仍被拒绝，域名规则、网络姿态和污点规则照常适用。

<details>
<summary>实现内部机制——点击展开</summary>

**按环境隔离与身份绑定。** `attach()` 为一个 `EnvironmentId` 绑定专属监听器：位于 `<socketRoot>/<sha256(id) 的前 16 位十六进制>/`（定长路径，满足 `sun_path` 限制）的 Unix 套接字 `g.sock`（凭据网关）、`p.sock`（正向代理），启用 DNS 时还有 `d.sock`（DNS 转发器）。`socketRoot` 与按环境目录都经过 `lstat` 校验，确保不是符号链接且归宿主机有效 UID 所有（`socketRoot` 为 `0o700`，环境目录为 `0o711`），每个已绑定套接字在 `chmod 0o666` 前经 `lstat().isSocket()` 校验，目录以 `readOnly: true` 挂载到容器内，因此容器进程可以 `connect()`，即使容器与宿主机 UID 相同，内核也会拒绝 `unlink`、`symlink` 与 `rename`。身份属于套接字，环境无法冒用其他智能体的授权，宿主机上也没有任何监听器绑定 TCP 或 UDP 地址。提供方按 `attach()` 返回的 `relays` 在容器内运行中继（`environment-docker` 在 `sockets` 模式下以只读方式挂载该目录并把中继作为第一个进程启动，在 `admin-only` 模式下把每个中继连接经 exec 隧道交给 `connect(socket)`）：它在容器内监听 `127.0.0.1`，在保留半关闭与空闲超时的前提下把 TCP 端口转发到套接字，并把收到的 DNS UDP 数据报按 RFC 1035 的两字节长度前缀封装到 `d.sock`；`d.sock` 强制执行 `dnsMaxMessageBytes`（拒绝短于 12 字节 DNS 头或超过上限的帧）、`dnsMaxPendingBytes`、`dnsMaxInFlightPerSocket`、`dnsMaxConnections` 与写背压。同一环境的并发挂载与释放逐个执行，`AbortSignal` 取消会释放已启动的全部资源。

**凭据网关。** 路由形如 `/<service>/<path>`。每个路径段先做百分号解码，若为 `.`、`..` 或含分隔符、反斜杠、NUL 字节则拒绝。网关丢弃逐跳头、调用方的所有 `Authorization` 头以及被注入的头或查询参数（不区分大小写匹配），每次请求现解析 `credentialRef` 使轮换立即生效，仅在通往上游的 HTTPS 跳上注入密钥，并从上游响应头中遮蔽密钥的原文、百分号编码、表单编码（`+`）、Base64 以及 Basic 头 Base64 形式。请求与响应中的逐跳头和被 `Connection` 点名的头由同一个过滤器移除。超过 `maxGatewayBodyBytes` 的请求体得到带 `Connection: close` 的 `413`。转发代理与网关在发送带类型错误之前，先在 `deniedBodyDrainBytes` 与 `deniedBodyDrainTimeoutMs` 内读取被拒绝请求的请求体，因此关闭连接不会触发重置而丢失该回复；超出任一上限则带 `Connection: close` 发送该错误。上游请求会被跟踪，客户端离开或网关关闭时即销毁。

**居民所属环境。** 当环境的所有者是居民（`ctx.environments` 的所有者记录，或以 `resident:` 开头的 `agentId`）时，每个服务与 git 请求都会先通过可选的 `residents`、`residentControls`、`workforceAdmission` 和 `workforceCredentialGrants` 服务检查：该居民存在且未归档、未冻结、未被 `residents.denyAdmission()`（当必需的工作人员或预算准入所有者未挂载时默认拒绝）或工作人员准入拒绝，并且持有该凭据的有效授权，或该凭据列在 workforce 设置 `credentials.residentOpenNames` 中。从未被任何授权提及的名称被拒绝。凭据解析之后、缓冲正文到达之后、写出上游状态与响应头之前，以及流式请求或响应的每个数据块都要通过同一检查。拒绝返回 `403 CREDENTIAL_NOT_GRANTED` 并附不含密钥的审计记录；已打开的流会在响应头写出前或下一个数据块时被销毁并记录 `tunnel-revoke`，因此授权撤销、冻结或离职会立即阻止后续请求并终止在途请求。居民所属环境在缺少 `residents` 或 `workforceCredentialGrants` 服务时被拒绝。

**git 远端。** 每个 `gitServices` 条目都是指向 `https://<host>` 的网关路由 `/<name>/…`。`attach()` 只为挂载时已授予该环境的远端返回经 shell 单引号转义的 `GIT_CONFIG_PARAMETERS` 条目（之后的放宽在下次挂载时生效）；使用 `GIT_CONFIG_PARAMETERS` 而非 `GIT_CONFIG_KEY_*` 可避免被 `/opt/orsus/helper` 的 `scrubbedParentEnv()` 清除。它让 `git` 把 `https://<host>/<pathPrefix>/` 与 `https://<host>/<pathPrefix>.git` 改写为 `<网关 URL>/<name>/` 之下的相同路径（`url.<base>.insteadOf`），因此 `<pathPrefix>-docs` 之类的同级仓库保持原 URL，远端必须写成带 `.git` 后缀或尾部斜杠才会经过网关；环境内不存在凭据助手、助手脚本或凭据端点。该路由只服务智能 HTTP：`GET …/info/refs?service=git-upload-pack` 或 `git-receive-pack`，以及 `POST …/git-upload-pack` 或 `git-receive-pack`。其他路径、方法或查询得到 `EGRESS_DENIED`；`pathPrefix`（该前缀、其子路径以及带 `.git` 的前缀）之外的仓库得到 `CREDENTIAL_NOT_GRANTED`。通过授权、污染与凭据检查后，网关解析 `credentialRef`，在通往上游的跳上添加使用 `username` 的 HTTP Basic 认证，并不缓冲地流式传输请求与响应正文，因此大包与分块包不受 `maxGatewayBodyBytes` 限制。污染状态下拒绝 git 请求，除非条目设置 `allowWhenTainted`。拒绝沿用与其他网关决策相同的带类型错误与 `git-credential` 审计记录。

**无 TLS 拦截的正向代理。** Node 的 HTTP 解析器负责切分普通 HTTP，因此保持连接上的每个请求都按自身的方法、目标与 `Host` 头单独评估；`Host` 不匹配、URL 内嵌凭据与相对目标得到 `400`。`CONNECT` 仅限 TLS：客户端首批字节必须是 ClientHello，其 SNI 须等于 `CONNECT` 主机，80 端口上的其他协议被拒绝。SNI 解析器扫描全部扩展，拒绝 ECH 与 ESNI、重复的 `server_name` 扩展以及缺失的名称。域名只解析一次，只要任一应答属于回环、私有、链路本地、元数据、IPv4 映射、NAT64、6to4 或 Teredo 地址，代理就拒绝连接，并且只拨号已检查过的地址，所以 DNS 重绑定无法改变已批准名称的去向。IP 字面量与数字形式的主机写法（`2130706433`、`0x7f.1`、`[::ffff:7f00:1]`）在解析前即被拒绝。`setTainted` 与策略变更会从目标被允许的那一刻起重新评估每个交换，包括仍在等待 ClientHello 的 `CONNECT` 套接字、名称仍在解析的交换，以及所有进行中的网关与 git 请求，并关闭不再允许的交换（审计记录为 `tunnel-revoke`）。客户端离开或代理关闭时若名称仍在解析，则不会打开上游连接。

**持久化、审计与清理。** 策略持久化于 `egress_policy` 存储域（`egress_policies` 表，基于 `revision` 做比较并交换）。每次决策向 `onAudit()` 订阅者与 `egress/audit` 发出 `EgressAuditEvent`，监听器失败被限制在局部。释放挂载或卸载插件会关闭全部服务端与套接字、中止进行中的上游请求与 DNS 查询、删除套接字，并最后关闭存储域。重启的提供方会先重新挂载仍在运行的环境，再为其提供服务，因为被挂载的目录在宿主机进程重启后依然存在。

| 源文件 | 职责 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.egress`：挂载、策略存储、污染、审计 |
| [`src/gateway.ts`](src/gateway.ts) | 凭据网关，含流式传输的 git 远端 |
| [`src/forward-proxy.ts`](src/forward-proxy.ts) | 普通 HTTP、`CONNECT` 与原始 TLS 处理及固定地址拨号 |
| [`src/sni.ts`](src/sni.ts) | ClientHello 解析器 |
| [`src/dns.ts`](src/dns.ts) | 基于带长度前缀 Unix 流的 DNS 转发器 |
| [`src/sockets.ts`](src/sockets.ts) | 按环境的套接字目录与路径 |
| [`src/policy.ts`](src/policy.ts) | 域名评估与地址分类 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [环境子系统](../../../docs/subsystems/environments.zh.md)：环境生命周期、出站代理与生成的 `ctx.egress` Cordis API 参考。
- [凭据子系统](../../../docs/subsystems/credentials.zh.md)：`ctx.credentials` 按请求解析、轮换与依赖报告。
- [Docker 环境提供方](../environment-docker/README.zh.md)：消费 `EgressSeam` 的按环境内部网络实现。

<a id="model-experience"></a>
## 模型体验

### 环境出站与凭据网关

#### 模型看到什么

本包不注册任何提示文本或模型工具。当隔离环境中的工具访问被拒域名或未授权网关服务时，网关或正向代理返回携带稳定错误码（`EGRESS_DENIED` 或 `CREDENTIAL_NOT_GRANTED`）且不含密钥与宿主机路径的结构化 JSON 错误；工具将该拒绝作为普通工具结果上报给模型。

#### Token 影响

对提示词与工具模式无直接 token 影响。拒绝仅在失败工具结果中增加简短错误文本。

#### KV 缓存影响

本包不追加或修改系统提示词及历史会话消息，既有提示前缀保持可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **中继由提供方负责。** 本包只提供套接字。提供方必须在环境内为 `relays` 运行环回中继，并挂载 `mounts` 或把每个中继连接交给 `connect(socket)`，`environment-docker` 使用 `env-core` 镜像中的 `egress-relay.mjs` 做到这一点。不启动中继的提供方会让环境没有出站访问。
- **无法自定义基础 URL 的客户端留在宿主机侧。** 由于不安装 TLS 拦截根 CA，任何需要密钥且无法修改基础 URL 的 SDK 或 CLI 必须作为宿主机侧 MCP 服务器运行，而非放入隔离环境内。
- **污染来自污染插件或显式调用方。** `@moonweaveai/orsus-experimental-taint` 为受污染会话租用的每个环境调用 `ctx.egress.setTainted`，并仅在经验证的输入后清除它自己设置的标记。其他调用方仍可调用 `setTainted(environmentId, boolean)`；一个调用方设置的标记不会被另一个调用方清除。
- **网页浏览按持有方开放一个轮次。** `openWebBrowsing(environmentId, holder, { approvedBy, reason })` 让正向代理与 DNS 请求无论是否受污染都可访问任意公网域名，直到最后一个持有方调用 `closeWebBrowsing`；此时已打开的隧道与进行中的请求会立即重新评估。显式拒绝规则、私有与 IP 字面量目标、`allowedPorts`、`disabled` 姿态以及凭据网关的污染拒绝仍然生效。`computer-use-host-screen` 为其用户批准了智能体桌面输入的 Session 开放浏览，并在该批准结束时关闭；每次变化都记为 `browsing-change` 审计记录。该状态只保存在内存中。
- **路由验证。** `environment-docker/tests/host-route.e2e.ts` 默认使用本地测试代理。将 `ORSUS_ENV_ROUTE_COMPARE_PORT` 设为当前宿主机回环 HTTP 代理的端口，可对比宿主与隔离环境从 `https://example.com/` 获取的响应。额外设置 `ORSUS_ENV_COMPARE_EXIT=1` 会访问 [ipify](https://www.ipify.org/)，仅判断公网 IPv4 是否相同。
- **验收用例不是普通测试。** `tests/secret-egress-adversarial.spec.ts`（中继试验台，无容器引擎）与 `environment-docker/tests/egress-adversarial.e2e.ts`（真实 Docker）是 ADV-15 至 ADV-18 与页面注入的验收用例，不得削弱或删除。只有 Docker 提供方使用出站接缝，因此已验收的出站范围仅限 Docker；Apple `container` 提供方仅支持离线（[环境](../../../docs/subsystems/environments.zh.md)）。
- **git 远端只覆盖经中继的智能 HTTP。** git 无法连接 Unix 套接字，因此通过 `gatewayHostname` 与 `GIT_CONFIG_PARAMETERS` 中的中继环回端口访问网关。哑 HTTP、Git LFS 与 `ssh://` 远端会被拒绝或不被改写，上游重定向也不会被改写，被重定向的请求会不带凭据离开网关。仅对其凭据可承受污染风险的仓库设置 `allowWhenTainted`，因为同一远端同时服务拉取与推送。
- **ClientHello 检查无法看穿 GREASE ECH。** 带有 ECH 扩展的 ClientHello 即使外层 SNI 被允许也会被拒绝，因此总是发送 GREASE ECH 的客户端需要关闭 ECH。
- **固定的中继端口适用于每个环境。** `containerProxyPort`、`containerGatewayPort` 与 `containerDnsPort` 是每个容器的环回端口，因此修改它们在容器重建之前不会影响已挂载的环境。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
