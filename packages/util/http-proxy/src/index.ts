/**
 * Outbound HTTP proxy support for Orsus.
 *
 * Node's built-in `fetch` ignores `HTTP_PROXY` and friends, so every harness request would connect
 * directly no matter what the user exported. The launcher resolves one policy from the launch
 * environment and installs it as undici's global dispatcher, which is what `fetch` resolves — so
 * LLM adapters, web search, MCP over HTTP, and telemetry are covered without touching their code.
 *
 * This is a library, not a plugin: transport policy has one answer per process, so there is nothing
 * for a composition to mount, swap, or scope.
 *
 * Without an environment proxy the operating system's proxy is followed while the process runs.
 *
 * Four functions, one per way a caller needs the policy — install it, ask how to send one request,
 * build a child's environment, and strip the ambient one for a replay.
 * @module @moonweaveai/orsus-http-proxy
 */

export {
  clearedProxyEnv,
  installProxyFromEnvironment,
  proxyEnvironmentForChild,
  proxyRouteFor,
  refreshProxyRoute,
  type ProxyRoute,
} from './install.ts'
export { readSystemProxy, type ProxyQuery, type SystemRouteOptions } from './follow.ts'
export { readPacFile, singlePacProxy, type ReadPac } from './pac.ts'
export { encodeIpv6Bytes, socksConnect } from './socks.ts'
export { proxiedSocket } from './tunnel.ts'
export {
  detectSystemProxyEnv,
  systemRouteEnv,
  type SystemProxyExec,
} from './system-proxy.ts'
export { bypassesProxy, isLoopbackHost, proxyForUrl, resolveProxyPolicy, type ProxyPolicy } from './policy.ts'
