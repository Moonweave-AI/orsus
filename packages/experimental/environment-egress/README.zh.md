---
description: "面向隔离环境的宿主机反向代理凭据网关、git 凭据助手、无 TLS 拦截的 SNI/DNS 正向代理、出站策略与审计流。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-environment-egress

[English](README.md) | 中文

## 概述

挂载 `ctx.egress`（`EgressService`），在无 TLS 拦截的前提下控制隔离智能体环境的全部出站流量与凭据注入。每个环境拥有一个挂载到容器内的 Unix 套接字及可选 `gateway.cantilune.internal` 端点的宿主机反向代理，将 `/<service>/…` 转发至已配置的 HTTPS 上游并按请求从 `ctx.credentials` 解析注入凭据，同时为镜像内 `git` 凭据助手提供 `/_git/credential`。每个环境的正向代理仅检查 `CONNECT` 主机、明文 TLS ClientHello SNI 与 DNS 查询，强制执行 `balanced`、`strict` 或 `disabled` 姿态、按环境允许/拒绝列表、即时生效的已审批放宽以及污染自动切回 `strict`，并将每条决策发往 `egress/audit`。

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
| `gatewayHostname`、`gatewayTcpHost`、`gatewayTcpPort`、`gatewayAdvertiseIp` | `'gateway.cantilune.internal'`、`'127.0.0.1'`、`0`、自动推导 | 可选的回环 TCP 网关监听器与暴露给环境 `/etc/hosts` 的主机映射。 |
| `proxyBindHost`、`proxyBindPort` | `'127.0.0.1'`、`0` | 每个环境 SNI/`CONNECT`/HTTP 正向代理的监听地址与端口。 |
| `dnsForwarderEnabled`、`dnsBindHost`、`dnsBindPort` | `true`、`'127.0.0.1'`、`0` | 启用按环境 UDP DNS 转发器，对策略拒绝的域名直接返回 `REFUSED`。 |
| `gitCredentialHelperPath` | `'/usr/local/bin/git-credential-cantilune'` | 在 `GIT_CREDENTIAL_HELPER` 中暴露的容器内路径。 |
| `strictAllowDomains`、`balancedAllowDomains`、`balancedWriteDomains`、`denyDomains` | 包源/学术默认列表、`[]`、`[]` | 经校验的精确或 `*.` 域名列表；显式拒绝规则始终优先于允许列表。 |
| `balancedAllowGeneralHttpRead`、`allowedPorts` | `true`、`[80, 443]` | 控制未受污染 `balanced` 姿态下的普通 HTTP `GET`/`HEAD` 读取以及允许的 TCP 目标端口。 |
| `upstreamTimeoutMs`、`handshakeTimeoutMs`、`maxClientHelloBytes`、`maxGatewayBodyBytes`、`maxAuditEntries` | `30000`、`10000`、`16384`、`16777216`、`10000` | 经校验的超时、解析缓冲区上限、请求体上限与内存审计环形缓冲区容量。 |
| `services`、`gitServices` | `{}` | 已配置的 HTTPS 反向代理服务（`/<service>/…`）与 `/_git/credential` 主机条目及按智能体授权列表。 |

未知配置键、非 `https:` 网关上游、URL 内嵌凭据、非法域名模式、非法 `CredentialRef` 名称以及越界数值在加载时即失败，不会注册任何服务。

### 挂载环境与实时更新策略

`ctx.egress` 在结构上直接满足 `@moonweaveai/dsh-experimental-environment-docker` 的 `EgressSeam`，因此 Docker 提供方无需改动即可直接使用。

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

**按环境隔离与身份绑定。** 调用 `attach()` 会为该 `EnvironmentId` 绑定专属监听器（位于 `0o700` 按环境目录内的 `0o600` Unix 套接字、可选回环 TCP 网关、TCP SNI/`CONNECT`/HTTP 正向代理与可选 UDP DNS 转发器）。由于身份绑定在监听器而非 HTTP 请求头上，环境无法伪造其他智能体的授权。

**无密钥暴露的凭据网关。** 网关路由剥离逐跳头与伪造鉴权头，每次请求通过 `ctx.credentials.resolve()` 现解析 `service.credentialRef` 使轮换立即生效，仅在宿主机到上游的 HTTPS 跳上以请求头、查询参数或 Basic 认证注入密钥，并在拒绝或失败时返回不含密钥与宿主机路径的清理错误（`CREDENTIAL_NOT_GRANTED`、`EGRESS_DENIED`、`EGRESS_UPSTREAM_ERROR`）。`git-credential-cantilune` 按需查询 `/_git/credential`，并将 `store` 与 `erase` 作为空操作处理。

**无拦截的 SNI 与 DNS 代理。** 正向代理永不终结 TLS、不持有私有 CA，也不向 `EgressAttachment` 添加任何 CA 环境变量或挂载。对原始 TLS 连接仅检查明文 ClientHello 字节中的 SNI；对 HTTP `CONNECT` 强制校验目标主机并核对 ClientHello SNI 与 `CONNECT` 主机一致以阻止域前置，随后将未经修改的 ClientHello 字节直接透传至上游。调用 `setTainted(id, true)` 后有效姿态立即切换为 `'strict'`，拒绝仅限 balanced 的域名、普通 HTTP 读取与带凭据写操作，直至调用 `setTainted(id, false)`。

**持久化、审计与清理。** 策略持久化于 `egress_policy` 存储域（`egress_policies` 表，基于 `revision` 做 CAS）。每次决策以容错派发方式向 `onAudit()` 订阅者与 `egress/audit` 发出 `EgressAuditEvent`。释放挂载或卸载插件时会关闭全部服务端、销毁活动套接字、在不跟随符号链接的前提下删除 Unix 套接字，并最后关闭存储域。

<a id="further-exploration"></a>
## 延伸阅读

- [环境子系统](../../../docs/subsystems/environments.zh.md)：环境生命周期、Docker `EgressSeam` 与生成的 `ctx.egress` Cordis API 参考。
- [凭证子系统](../../../docs/subsystems/credentials.zh.md)：`ctx.credentials` 按请求解析、轮换与依赖报告。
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

- **容器到宿主机的路由依赖提供方网桥。** 回环 TCP 网关与正向代理地址在宿主机网络测试中可直接访问；容器提供方通过 `EgressAttachment` 及各提供方自身的网桥路由将内部网络接入这些宿主机监听器。
- **无法自定义基础 URL 的客户端留在宿主机侧。** 由于不安装 TLS 拦截根 CA，任何需要密钥且无法修改基础 URL 的 SDK 或 CLI 必须作为宿主机侧 MCP 服务器运行，而非放入隔离环境内。
- **在 S8-1 接入轮次污染前，污染信号由调用方显式触发。** 调用方当前直接调用 `ctx.egress.setTainted(environmentId, boolean)`；来自 `taint` 子系统的自动传播随 S8-1 交付。
- **按请求的 git 助手通过 stdin/stdout 将令牌交给 `git`。** 尽管密钥从不出现在环境变量、文件或进程参数中且 `store`/`erase` 为空操作，使用凭据助手的 `git` 子进程仍会在该次 HTTPS 操作期间于内存中持有令牌；支持 HTTP 反向代理 URL 的仓库可通过 `/<service>/…` 路由进一步避免内存中接触令牌。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
