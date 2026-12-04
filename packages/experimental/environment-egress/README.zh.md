---
description: "面向隔离环境的宿主机反向代理凭据网关（含带凭据的 git 远端）、无 TLS 拦截的 SNI/DNS 正向代理、出站策略与审计流。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-environment-egress

[English](README.md) | 中文

## 概述

让隔离的智能体环境调用获批的 HTTPS API、通过 HTTPS 运行 `git` 并访问允许的主机，而环境内不持有凭据值，也不需要拦截 TLS 的 CA。按环境的凭据网关仅在宿主机到上游的跳上注入密钥，正向代理与 DNS 转发器强制执行 `balanced`、`strict` 或 `disabled` 姿态，并支持即时生效的已审批放宽与污染后切回 `strict`。每条决策都会发往 `egress/audit`。任何需要出站访问的环境都可选用本包。容器仍需要一条通往宿主机监听器的路由，本包无法单独提供。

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

当隔离的智能体环境（`environment-docker` 或后续虚拟机/容器提供方）需要出站网络访问或带鉴权的 API 与 `git` 操作，同时要求密钥严格留在宿主机且环境内不安装任何中间人根 CA 时，选择本包。加载本插件前需先挂载 `@moonweaveai/dsh-storage-domain` 与 `ctx.credentials` 提供方。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-environment-egress'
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
          - researcher-1
    gitServices:
      github:
        host: github.com
        credentialRef: GITHUB_TOKEN
        allowedAgents:
          - researcher-1
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `posture` | `'balanced'` | `resolve()` 填充的基础出站姿态（`'balanced'`、`'strict'` 或 `'disabled'`）；受污染轮次始终强制使用 `'strict'`。 |
| `socketRoot`、`containerSocketPath` | `$XDG_RUNTIME_DIR` 或 tmpdir、`'/run/cantilune-egress/gateway.sock'` | 存放按环境 Unix 套接字的宿主机目录以及容器内绑定挂载目标路径。 |
| `gatewayHostname`、`gatewayTcpHost`、`gatewayTcpPort`、`gatewayAdvertiseIp` | `'gateway.cantilune.internal'`、`'127.0.0.1'`、`0`、自动推导 | 由每次挂载专属令牌保护的可选 TCP 网关监听器，以及暴露给环境 `/etc/hosts` 的主机映射。`gatewayTcpHost` 为空时禁用该监听器。 |
| `proxyBindHost`、`proxyBindPort`、`proxyAdvertiseHost` | `'127.0.0.1'`、`0`、实际绑定地址 | 每个正向代理的监听地址与端口，以及容器通过其他地址访问时写入 `HTTP_PROXY` 的主机。 |
| `dnsForwarderEnabled`、`dnsBindHost`、`dnsBindPort`、`dnsAdvertiseHost`、`dnsTtlSeconds` | `true`、`'127.0.0.1'`、`0`、实际绑定地址、`5` | 按环境 UDP DNS 转发器：对策略拒绝的域名返回 `REFUSED`，并可设置对外地址与应答 TTL。 |
| `strictAllowDomains`、`balancedAllowDomains`、`balancedWriteDomains`、`denyDomains` | 包源/学术默认列表、`[]`、`[]` | 经校验的精确或 `*.` 域名列表；显式拒绝规则始终优先于允许列表。 |
| `balancedAllowGeneralHttpRead`、`allowedPorts` | `true`、`[80, 443]` | 控制未受污染 `balanced` 姿态下的普通 HTTP `GET`/`HEAD`/`OPTIONS` 读取以及允许的 TCP 目标端口。 |
| `upstreamTimeoutMs`、`handshakeTimeoutMs`、`maxClientHelloBytes`、`maxGatewayBodyBytes`、`maxAuditEntries` | `30000`、`10000`、`16384`、`16777216`、`10000` | 经校验的超时、解析缓冲区上限、请求体上限与内存审计环形缓冲区容量。 |
| `upstreamCaPems` | `[]` | 网关上游额外信任的 PEM 证书（例如私有 CA）；系统根证书仍然受信。 |
| `services`、`gitServices` | `{}` | 已配置的 HTTPS 反向代理服务与 git 远端，均以 `/<name>/…` 提供并带按智能体授权列表。git 远端可设置 `pathPrefix`、`username` 与 `allowWhenTainted`，服务可设置 `allowWriteWhenTainted`。git 远端需要 TCP 网关监听器。 |

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-environment-egress)列出全部可接受字段。未知配置键、非 `https:` 网关上游、URL 内嵌凭据、非法域名模式、重复的 git `(host, pathPrefix)`、与服务同名的 git 远端、没有 TCP 网关监听器的 `gitServices`、非法证书、非法 `CredentialRef` 名称、超出 Unix 套接字路径长度的 `socketRoot` 以及越界数值在加载时即失败，不会注册任何服务。

### 挂载环境与实时更新策略

`ctx.egress.attach()` 的请求与结果字段与 `@moonweaveai/dsh-experimental-environment-docker` 的 `EgressSeam` 相同，提供方可将 `ctx.egress` 作为该接缝传入。对同一环境再次挂载只能收窄其已存储的策略；来自不同主体的请求会替换策略并丢弃先前的授权。可选的 `listen: { host }` 会把该次挂载的正向代理、TCP 网关与 DNS 转发器绑定并通告在同一个 IP 字面量上，而不是部署配置中的地址；未指定地址（`0.0.0.0`、`::`）会被拒绝，仅当 `proxyBindHost` 为环回地址时才接受环回地址，绑定失败会释放全部监听器并以 `EGRESS_UPSTREAM_ERROR` 失败。

```ts
import type { Context } from '@moonweaveai/cordis'
import { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-experimental-environment-egress'

declare const ctx: Context

const environmentId = EnvironmentId('env-research-1')
const attachment = await ctx.egress.attach({
  environmentId,
  networkName: 'cantilune-net-1',
  policy: { posture: 'balanced' },
  agentId: 'researcher-1',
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

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部机制——点击展开</summary>

**按环境隔离与身份绑定。** `attach()` 为一个 `EnvironmentId` 绑定专属监听器：位于 `<socketRoot>/<sha256(id) 的前 16 位十六进制>/g.sock` 的 `0o600` Unix 套接字（定长路径，满足 `sun_path` 限制）、可选 TCP 网关、正向代理与可选 UDP DNS 转发器。身份属于监听器，因此环境无法冒用其他智能体的授权。TCP 网关同时可被宿主机上的其他进程访问，所以需要 `attach()` 以 `CANTILUNE_GATEWAY_TOKEN` 返回的每次挂载专属令牌。同一环境的并发挂载与释放逐个执行，`AbortSignal` 取消会释放已启动的全部资源。

**凭据网关。** 路由形如 `/<service>/<path>`。每个路径段先做百分号解码，若为 `.`、`..` 或含分隔符、反斜杠、NUL 字节则拒绝。网关丢弃逐跳头、调用方的所有 `Authorization` 头以及被注入的头或查询参数（不区分大小写匹配），每次请求现解析 `credentialRef` 使轮换立即生效，仅在通往上游的 HTTPS 跳上注入密钥，并从上游响应头中遮蔽密钥的原文、百分号编码、表单编码（`+`）、Base64 以及 Basic 头 Base64 形式。请求与响应中的逐跳头和被 `Connection` 点名的头由同一个过滤器移除。超过 `maxGatewayBodyBytes` 的请求体得到带 `Connection: close` 的 `413`。上游请求会被跟踪，客户端离开或网关关闭时即销毁。

**居民所属环境。** 当环境的所有者是居民（`ctx.environments` 的所有者记录，或以 `resident:` 开头的 `agentId`）时，每个服务与 git 请求都会先通过可选的 `residents`、`residentControls`、`workforceAdmission` 和 `workforceCredentialGrants` 服务检查：该居民存在且未归档、未冻结、未被工作人员准入拒绝，并且在授权台账管理该凭据时持有有效授权。凭据解析之后以及缓冲正文到达之后，网关会再次检查，流式请求或响应的每个数据块也要通过同一检查。拒绝返回 `403 CREDENTIAL_NOT_GRANTED` 并附不含密钥的审计记录；已打开的流会在下一个数据块时被销毁并记录 `tunnel-revoke`，因此授权撤销、冻结或离职会立即阻止后续请求，并在下次数据到达时终止已打开的流。居民所属环境在缺少 `residents` 服务时被拒绝。

**git 远端。** 每个 `gitServices` 条目都是指向 `https://<host>` 的网关路由 `/<name>/…`。`attach()` 只为挂载时已授予该环境的远端返回 `GIT_CONFIG_*` 条目（之后的放宽在下次挂载时生效）。它们让 `git` 把 `https://<host>/<pathPrefix>/` 与 `https://<host>/<pathPrefix>.git` 改写为 `<网关 URL>/<name>/` 之下的相同路径（`url.<base>.insteadOf`），因此 `<pathPrefix>-docs` 之类的同级仓库保持原 URL，远端必须写成带 `.git` 后缀或尾部斜杠才会经过网关；这些条目还以 `http.extraHeader` 发送按挂载的网关令牌；环境内不存在凭据助手、助手脚本或凭据端点。该路由只服务智能 HTTP：`GET …/info/refs?service=git-upload-pack` 或 `git-receive-pack`，以及 `POST …/git-upload-pack` 或 `git-receive-pack`。其他路径、方法或查询得到 `EGRESS_DENIED`；`pathPrefix`（该前缀、其子路径以及带 `.git` 的前缀）之外的仓库得到 `CREDENTIAL_NOT_GRANTED`。通过授权、污染与凭据检查后，网关解析 `credentialRef`，在通往上游的跳上添加使用 `username` 的 HTTP Basic 认证，并不缓冲地流式传输请求与响应正文，因此大包与分块包不受 `maxGatewayBodyBytes` 限制。污染状态下拒绝 git 请求，除非条目设置 `allowWhenTainted`。拒绝沿用与其他网关决策相同的带类型错误与 `git-credential` 审计记录。

**无 TLS 拦截的正向代理。** Node 的 HTTP 解析器负责切分普通 HTTP，因此保持连接上的每个请求都按自身的方法、目标与 `Host` 头单独评估；`Host` 不匹配、URL 内嵌凭据与相对目标得到 `400`。`CONNECT` 仅限 TLS：客户端首批字节必须是 ClientHello，其 SNI 须等于 `CONNECT` 主机，80 端口上的其他协议被拒绝。SNI 解析器扫描全部扩展，拒绝 ECH 与 ESNI、重复的 `server_name` 扩展以及缺失的名称。域名只解析一次，只要任一应答属于回环、私有、链路本地、元数据、IPv4 映射、NAT64、6to4 或 Teredo 地址，代理就拒绝连接，并且只拨号已检查过的地址，所以 DNS 重绑定无法改变已批准名称的去向。IP 字面量与数字形式的主机写法（`2130706433`、`0x7f.1`、`[::ffff:7f00:1]`）在解析前即被拒绝。`setTainted` 与策略变更会从目标被允许的那一刻起重新评估每个交换，包括仍在等待 ClientHello 的 `CONNECT` 套接字、名称仍在解析的交换，以及所有进行中的网关与 git 请求，并关闭不再允许的交换（审计记录为 `tunnel-revoke`）。客户端离开或代理关闭时若名称仍在解析，则不会打开上游连接。

**持久化、审计与清理。** 策略持久化于 `egress_policy` 存储域（`egress_policies` 表，基于 `revision` 做比较并交换）。每次决策向 `onAudit()` 订阅者与 `egress/audit` 发出 `EgressAuditEvent`，监听器失败被限制在局部。释放挂载或卸载插件会关闭全部服务端与套接字、中止进行中的上游请求与 DNS 查询、删除 Unix 套接字，并最后关闭存储域。

| 源文件 | 职责 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.egress`：挂载、策略存储、污染、审计 |
| [`src/gateway.ts`](src/gateway.ts) | 凭据网关，含流式传输的 git 远端 |
| [`src/forward-proxy.ts`](src/forward-proxy.ts) | 普通 HTTP、`CONNECT` 与原始 TLS 处理及固定地址拨号 |
| [`src/sni.ts`](src/sni.ts) | ClientHello 解析器 |
| [`src/dns.ts`](src/dns.ts) | UDP DNS 转发器 |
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

- **容器无法访问默认监听器。** 它们绑定并对外宣告 `127.0.0.1`，在 Docker 内部网络上那是容器自己的回环。`environment-docker` 会把网络的网关地址作为 `listen` 传入；其他提供方必须同样处理，或把 `proxyBindHost`、`proxyAdvertiseHost`、`gatewayTcpHost`、`gatewayAdvertiseIp` 及 DNS 对应项设为网络可达的地址。
- **无法自定义基础 URL 的客户端留在宿主机侧。** 由于不安装 TLS 拦截根 CA，任何需要密钥且无法修改基础 URL 的 SDK 或 CLI 必须作为宿主机侧 MCP 服务器运行，而非放入隔离环境内。
- **污染信号需显式触发。** 调用方直接调用 `ctx.egress.setTainted(environmentId, boolean)`；目前没有子系统自动传播轮次污染。
- **git 远端只覆盖经 TCP 网关的智能 HTTP。** git 无法连接 Unix 套接字，因此通过 `gatewayHostname` 与 `GIT_CONFIG_*` 中的令牌访问网关。哑 HTTP、Git LFS 与 `ssh://` 远端会被拒绝或不被改写，上游重定向也不会被改写，被重定向的请求会不带凭据离开网关。仅对其凭据可承受污染风险的仓库设置 `allowWhenTainted`，因为同一远端同时服务拉取与推送。
- **ClientHello 检查无法看穿 GREASE ECH。** 带有 ECH 扩展的 ClientHello 即使外层 SNI 被允许也会被拒绝，因此总是发送 GREASE ECH 的客户端需要关闭 ECH。
- **网关 TCP 端口复用。** 固定的 `gatewayTcpPort` 只能服务一个已挂载环境；在同一端口挂载第二个环境会失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
