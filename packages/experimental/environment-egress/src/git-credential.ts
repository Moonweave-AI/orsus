/**
 * Git credential helper protocol and in-image helper script generator.
 * Queries the Host credential gateway per request (`POST /_git/credential`) without
 * storing secrets in environment variables, files, or process arguments.
 * @module @moonweaveai/dsh-experimental-environment-egress/git-credential
 */

import { request as httpRequest } from 'node:http'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { EgressError } from './errors.ts'
import type { GitCredentialClientLimits, GitCredentialEndpoint, GitCredentialQuery, GitCredentialResponse } from './types.ts'

/** Options for rendering the standalone in-image `git-credential-cantilune` executable script. */
export interface RenderGitCredentialHelperOptions {
  /** Environment variable naming the mounted gateway Unix socket (defaults to `'CANTILUNE_GATEWAY_SOCKET'`). */
  readonly socketEnvVar?: string | undefined
  /** Environment variable naming the fallback HTTP gateway URL (defaults to `'CANTILUNE_GATEWAY_URL'`). */
  readonly urlEnvVar?: string | undefined
  /** Environment variable naming the TCP gateway token (defaults to `'CANTILUNE_GATEWAY_TOKEN'`). */
  readonly tokenEnvVar?: string | undefined
  /** Default in-container Unix socket path when neither variable is set (defaults to `'/run/cantilune-egress/gateway.sock'`). */
  readonly defaultSocketPath?: string | undefined
  /** Maximum `git` input characters the script reads before it refuses the operation. */
  readonly maxInputBytes: number
  /** Maximum gateway response bytes the script accepts. */
  readonly maxResponseBytes: number
  /** Deadline in milliseconds for the gateway request. */
  readonly timeoutMs: number
}

/**
 * Parse `key=value` lines emitted by `git` on stdin into a {@link GitCredentialQuery}.
 * Stops at the first blank line per `git-credential(1)`.
 * @param input - raw stdin text from `git`.
 * @returns parsed query attributes.
 * @throws EgressError `EGRESS_INPUT_INVALID` when `protocol` or `host` is absent.
 */
export function parseGitCredentialInput(input: string): GitCredentialQuery {
  const attrs = new Map<string, string>()
  for (const rawLine of input.split(/\r?\n/u)) {
    if (rawLine === '') break
    const sep = rawLine.indexOf('=')
    if (sep <= 0) continue
    const key = rawLine.slice(0, sep)
    const value = rawLine.slice(sep + 1)
    attrs.set(key, value)
  }
  const protocol = attrs.get('protocol') ?? ''
  const host = attrs.get('host') ?? ''
  if (protocol.length === 0 || host.length === 0) {
    throw new EgressError('Git credential query requires both `protocol` and `host` attributes.', 'EGRESS_INPUT_INVALID')
  }
  const path = attrs.get('path')
  const username = attrs.get('username')
  return {
    protocol,
    host,
    ...(path === undefined ? {} : { path }),
    ...(username === undefined ? {} : { username }),
  }
}

/**
 * Format a gateway credential response into `git-credential(1)` stdout wire format.
 * Rejects CR, LF, or NUL bytes in values to prevent attribute injection.
 * @param response - username and password pair returned by the gateway.
 * @returns formatted `username=...\npassword=...\n\n` output.
 * @throws EgressError `EGRESS_INPUT_INVALID` when a field contains line breaks or NUL bytes.
 */
export function formatGitCredentialOutput(response: GitCredentialResponse): string {
  if (/[\r\n\0]/.test(response.username) || /[\r\n\0]/.test(response.password)) {
    throw new EgressError('Git credential response contains forbidden control characters.', 'EGRESS_INPUT_INVALID')
  }
  return `username=${response.username}\npassword=${response.password}\n\n`
}

/**
 * Request a per-operation git credential from the Host credential gateway (`POST /_git/credential`).
 * @param query - parsed git credential query attributes.
 * @param endpoint - Unix socket or HTTP URL of the Host credential gateway.
 * @param limits - response size and time bounds.
 * @param signal - cancels the gateway request.
 * @returns username and password pair when granted.
 * @throws EgressError `CREDENTIAL_NOT_GRANTED` on HTTP 403 or `EGRESS_UPSTREAM_ERROR` on transport failure.
 */
export async function requestGitCredential(
  query: GitCredentialQuery,
  endpoint: GitCredentialEndpoint,
  limits: GitCredentialClientLimits,
  signal?: AbortSignal,
): Promise<GitCredentialResponse> {
  const payload = JSON.stringify({
    protocol: query.protocol,
    host: query.host,
    ...(query.path === undefined ? {} : { path: query.path }),
  })

  const response = await postGatewayJson(endpoint, '/_git/credential', payload, limits, signal)
  if (response.statusCode === 403) {
    throw new EgressError(
      `Git credential for host '${query.host}' is not granted to this environment.`,
      'CREDENTIAL_NOT_GRANTED',
      { domain: query.host },
    )
  }
  if (response.statusCode !== 200) {
    throw new EgressError(
      `Credential gateway returned HTTP ${response.statusCode} for git credential lookup.`,
      'EGRESS_UPSTREAM_ERROR',
      { domain: query.host },
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(response.body)
  } catch (error: unknown) {
    throw new EgressError('Credential gateway returned invalid JSON for git credential lookup.', 'EGRESS_UPSTREAM_ERROR', {
      domain: query.host,
      cause: error,
    })
  }

  if (
    typeof parsed !== 'object'
    || parsed === null
    || !('username' in parsed)
    || !('password' in parsed)
    || typeof parsed.username !== 'string'
    || typeof parsed.password !== 'string'
    || parsed.username.length === 0
    || parsed.password.length === 0
  ) {
    throw new EgressError('Credential gateway returned an incomplete git credential payload.', 'EGRESS_UPSTREAM_ERROR', {
      domain: query.host,
    })
  }

  return { username: parsed.username, password: parsed.password }
}

/**
 * Execute one `git-credential` helper operation (`get`, `store`, or `erase`) against the Host gateway.
 * `store` and `erase` are strict no-ops so secrets are never written to disk inside the environment.
 * @param operation - git credential subcommand (`'get'`, `'store'`, or `'erase'`).
 * @param stdin - raw `key=value` attributes received from `git`.
 * @param endpoint - Unix socket or HTTP URL of the Host credential gateway.
 * @param limits - response size and time bounds of a `get` request.
 * @param signal - cancels a `get` request.
 * @returns formatted stdout lines (`''` for `store` and `erase`).
 */
export async function runGitCredentialHelper(
  operation: string,
  stdin: string,
  endpoint: GitCredentialEndpoint,
  limits: GitCredentialClientLimits,
  signal?: AbortSignal,
): Promise<string> {
  if (operation === 'store' || operation === 'erase') return ''
  if (operation !== 'get') {
    throw new EgressError(`Unsupported git credential operation '${operation}'.`, 'EGRESS_INPUT_INVALID')
  }
  const query = parseGitCredentialInput(stdin)
  const credential = await requestGitCredential(query, endpoint, limits, signal)
  return formatGitCredentialOutput(credential)
}

/**
 * Render the self-contained Node executable script installed in environment images
 * as `/usr/local/bin/git-credential-cantilune`. Contains no secrets and no Host paths.
 * @param options - response bounds and optional environment variable names and default in-container socket path.
 * @returns executable script source text ending with a newline.
 */
export function renderGitCredentialHelperScript(options: RenderGitCredentialHelperOptions): string {
  const socketEnv = options.socketEnvVar ?? 'CANTILUNE_GATEWAY_SOCKET'
  const urlEnv = options.urlEnvVar ?? 'CANTILUNE_GATEWAY_URL'
  const tokenEnv = options.tokenEnvVar ?? 'CANTILUNE_GATEWAY_TOKEN'
  const defaultSocket = options.defaultSocketPath ?? '/run/cantilune-egress/gateway.sock'
  const source = `#!/usr/bin/env node
'use strict';
const http = require('node:http');
const op = process.argv[2];
if (op === 'store' || op === 'erase') process.exit(0);
if (op !== 'get') { process.stderr.write('unsupported git credential operation\\n'); process.exit(1); }
const fail = () => process.exit(1);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; if (input.length > ${options.maxInputBytes}) fail(); });
process.stdin.on('end', () => {
  const attrs = Object.create(null);
  for (const line of input.split(/\\r?\\n/)) {
    if (line === '') break;
    const i = line.indexOf('=');
    if (i > 0) attrs[line.slice(0, i)] = line.slice(i + 1);
  }
  if (!attrs.protocol || !attrs.host) fail();
  const body = JSON.stringify({ protocol: attrs.protocol, host: attrs.host, path: attrs.path });
  const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) };
  const socketPath = process.env[${JSON.stringify(socketEnv)}];
  const baseUrl = process.env[${JSON.stringify(urlEnv)}];
  let target;
  if (socketPath) {
    target = { socketPath };
  } else if (baseUrl) {
    const u = new URL('/_git/credential', baseUrl);
    target = { hostname: u.hostname, port: u.port || 80 };
    const token = process.env[${JSON.stringify(tokenEnv)}];
    if (token) headers['x-cantilune-gateway-token'] = token;
  } else {
    target = { socketPath: ${JSON.stringify(defaultSocket)} };
  }
  const req = http.request({ ...target, path: '/_git/credential', method: 'POST', headers, timeout: ${options.timeoutMs} }, (res) => {
    let out = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { out += c; if (out.length > ${options.maxResponseBytes}) fail(); });
    res.on('end', () => {
      if (res.statusCode !== 200) fail();
      let data;
      try { data = JSON.parse(out); } catch (error) { fail(); }
      if (!data || !data.username || !data.password || /[\\r\\n\\0]/.test(data.username) || /[\\r\\n\\0]/.test(data.password)) fail();
      process.stdout.write('username=' + data.username + '\\npassword=' + data.password + '\\n\\n');
    });
  });
  req.on('timeout', () => { req.destroy(); });
  req.on('error', fail);
  req.end(body);
});
`
  return source
}

async function postGatewayJson(
  endpoint: GitCredentialEndpoint,
  path: string,
  payload: string,
  limits: GitCredentialClientLimits,
  signal?: AbortSignal,
): Promise<{ readonly statusCode: number; readonly body: string }> {
  return await new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
    }
    const timeout = limits.timeoutMs
    let req: ReturnType<typeof httpRequest>
    switch (endpoint.kind) {
      case 'unix':
        req = httpRequest({ socketPath: endpoint.socketPath, path, method: 'POST', headers, signal, timeout })
        break
      case 'http': {
        const target = new URL(path, endpoint.baseUrl)
        if (endpoint.token !== undefined) headers['x-cantilune-gateway-token'] = endpoint.token
        req = httpRequest({
          hostname: target.hostname.replace(/^\[|\]$/gu, ''),
          port: target.port,
          path: target.pathname,
          method: 'POST',
          headers,
          signal,
          timeout,
        })
        break
      }
      /* v8 ignore next 2 -- closed union checked by the compiler. */
      default:
        assertNever(endpoint)
    }

    req.on('timeout', () => { req.destroy(new Error('gateway request timed out')) })
    req.on('error', (error: Error) => {
      reject(new EgressError('Unable to reach credential gateway for git credential lookup.', 'EGRESS_UPSTREAM_ERROR', { cause: error }))
    })

    req.on('response', (res) => {
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > limits.maxResponseBytes) {
          req.destroy()
          reject(new EgressError('Credential gateway response exceeded maximum size.', 'EGRESS_UPSTREAM_ERROR'))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode as number,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
      res.on('error', (error: Error) => {
        reject(new EgressError('Credential gateway response stream failed.', 'EGRESS_UPSTREAM_ERROR', { cause: error }))
      })
    })

    req.end(payload)
  })
}
