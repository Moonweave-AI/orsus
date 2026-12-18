/** Validated settings of the environment browser runtime and their resolution. @module */

import z from '@moonweaveai/schemastery'
import { BrowserEnvironmentError } from './errors.ts'
import { CHROMIUM_MANAGED_POLICY_DIR } from './policy.ts'

/** Deployment configuration of the environment browser runtime. */
export interface Config {
  /** Chromium executable inside the environment. */
  chromiumCommand: string
  /** Executable inside the environment that runs the relay source (`node`). */
  relayCommand: string
  /** Persistent Chromium profile directory inside the environment; it must be writable by the environment user. */
  profileDir: string
  /** Managed policy directory of the Chromium distribution in env-gui. */
  policyDir: string
  /** File name of the profile policy the image carries inside `policyDir`. */
  policyFileName: string
  /** Chromium remote-debugging port on the environment's loopback. */
  cdpPort: number
  /** X display (`:99`) for a headed browser; absent runs Chromium headless. */
  display?: string | undefined
  /** Whether Chromium keeps its own process sandbox; the container is the isolation boundary, so the default passes `--no-sandbox`. */
  chromiumSandbox: boolean
  /** Host loopback port of each session endpoint; `0` lets the system choose and makes the endpoint known only through the session. */
  listenPort: number
  /** Milliseconds Chromium may take to answer on its debugging port. */
  startTimeoutMs: number
  /** Milliseconds between readiness probes. */
  pollIntervalMs: number
  /** Milliseconds a relay or browser process may take to exit after termination before it is abandoned. */
  stopGraceMs: number
  /** Maximum simultaneously open relay processes per environment browser. */
  maxRelays: number
  /** Maximum simultaneous CDP connections per Agent endpoint. */
  maxConnections: number
  /** Largest CDP message accepted from a client or the browser, in bytes. */
  maxMessageBytes: number
  /** Longest takeover summary this runtime produces, in UTF-16 code units. */
  summaryMaxChars: number
  /** Most visited page addresses a takeover summary lists. */
  summaryMaxUrls: number
  /** Most cookie domains a takeover summary lists. */
  summaryMaxCookieDomains: number
  /** Most cookie names listed under one domain. */
  summaryMaxNamesPerDomain: number
  /** Most file paths a takeover summary lists. */
  summaryMaxFiles: number
  /** Most workspace entries one before or after listing visits. */
  summaryMaxScanEntries: number
  /** Deepest workspace directory level a takeover listing enters. */
  summaryScanDepth: number
  /** Directory names a takeover listing never enters; the browser profile directory is skipped as well. */
  summaryIgnoredDirectories: string[]
  /** Milliseconds one request to the Agent's own browser may take while a takeover is recorded or summarized. */
  summaryRequestTimeoutMs: number
  /** When `true`, require an `Authorization: Bearer <secret>` header on every CDP gateway HTTP and WebSocket request. */
  requireBearerAuth: boolean
  /** When `true`, allow launching a managed local Chromium when the Agent is bound to the Host (`same-world`) environment. */
  allowHostWorld: boolean
  /** Route authorized Host bindings through the Agent’s Desktop tab by default. */
  useAgentTabForHost: boolean
  /**
   * When `true`, register attested CDP browser tools (`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`).
   */
  registerTools: boolean
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const positiveInt = (): z<number, number> => z.number().step(1).min(1)

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  chromiumCommand: z.string().pattern(/\S/u).default('chromium'),
  relayCommand: z.string().pattern(/\S/u).default('node'),
  profileDir: z.string().default('/workspace/.chromium-profile'),
  policyDir: z.string().default(CHROMIUM_MANAGED_POLICY_DIR),
  policyFileName: z.string().default('orsus-profile.json'),
  cdpPort: positiveInt().max(65535).default(9222),
  display: z.union([z.const(undefined), z.string()]),
  chromiumSandbox: z.boolean().default(false),
  listenPort: z.number().step(1).min(0).max(65535).default(0),
  startTimeoutMs: positiveInt().default(30_000),
  pollIntervalMs: positiveInt().default(250),
  stopGraceMs: positiveInt().default(2000),
  maxRelays: positiveInt().default(32),
  maxConnections: positiveInt().default(8),
  maxMessageBytes: positiveInt().default(64 * 1024 * 1024),
  summaryMaxChars: positiveInt().min(200).default(2000),
  summaryMaxUrls: positiveInt().default(20),
  summaryMaxCookieDomains: positiveInt().default(20),
  summaryMaxNamesPerDomain: positiveInt().default(8),
  summaryMaxFiles: positiveInt().default(30),
  summaryMaxScanEntries: positiveInt().default(5000),
  summaryScanDepth: z.number().step(1).min(0).default(6),
  summaryIgnoredDirectories: z.array(z.string().pattern(/^[^/\\\0]+$/u)).default(['.git', 'node_modules']),
  summaryRequestTimeoutMs: positiveInt().default(5000),
  requireBearerAuth: z.boolean().default(false),
  allowHostWorld: z.boolean().default(false),
  useAgentTabForHost: z.boolean().default(false),
  registerTools: z.boolean().default(false),
})

const ABSOLUTE_POSIX = /^\/(?:[^\0/]+\/?)*$/u
const DISPLAY = /^:\d+(?:\.\d+)?$/u
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/u

/**
 * Check settings that the schema cannot express, before anything starts.
 * @param config - schema-validated settings.
 * @returns the same settings, frozen.
 * @throws Error naming the first invalid field.
 */
export function resolveConfig(config: Config): Readonly<Config> {
  if (config.useAgentTabForHost && !config.allowHostWorld) {
    throw new BrowserEnvironmentError('useAgentTabForHost requires allowHostWorld.', 'BROWSER_ENV_POLICY')
  }
  if (!ABSOLUTE_POSIX.test(config.profileDir) || config.profileDir === '/') {
    throw new Error('browser-use-env: profileDir must be an absolute POSIX path inside the environment other than "/"')
  }
  if (config.policyDir !== CHROMIUM_MANAGED_POLICY_DIR) {
    throw new BrowserEnvironmentError(
      `Set policyDir to ${CHROMIUM_MANAGED_POLICY_DIR} and install the policy in that directory in the Chromium image.`,
      'BROWSER_ENV_POLICY',
    )
  }
  if (!FILE_NAME.test(config.policyFileName)) {
    throw new Error('browser-use-env: policyFileName must be a plain file name ending in ".json"')
  }
  if (config.display !== undefined && !DISPLAY.test(config.display)) {
    throw new Error('browser-use-env: display must look like ":99"')
  }
  return Object.freeze(Object.assign({}, config))
}
