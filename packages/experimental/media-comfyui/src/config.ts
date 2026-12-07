/**
 * Deployment settings of the ComfyUI media provider.
 * @module @moonweaveai/cantilune-experimental-media-comfyui/config
 */

import { isAbsolute } from 'node:path'
import z from '@moonweaveai/schemastery'

/** Deployment settings of the ComfyUI provider. */
export interface Config {
  /** Id of the environment that runs the ComfyUI server. Required: the plugin refuses to load without it. */
  environment: string
  /** Provider id that the `media` config selects. */
  providerId: string
  /** Numeric loopback address of the server inside the environment. */
  host: string
  /** TCP port of the server inside the environment. */
  port: number
  /** Executable inside the environment that runs the relay source (`node`). */
  relayCommand: string
  /** Milliseconds a relay process may take to exit before it is abandoned. */
  relayGraceMs: number
  /** Most relay processes one job keeps open at once. */
  maxConnections: number
  /** Absolute directory of workflow template files; absent selects the templates this package ships. */
  templateDirectory?: string | undefined
  /** Milliseconds between checks of a submitted workflow. */
  pollIntervalMs: number
  /** Milliseconds one HTTP request may take. */
  requestTimeoutMs: number
  /** Milliseconds a job may take from submission to its last output, excluding cancellation cleanup. */
  jobTimeoutMs: number
  /** Largest HTTP response body accepted from the server, in bytes. */
  maxOutputBytes: number
  /** Largest input image uploaded to the server, in bytes. */
  maxUploadBytes: number
  /** Price of one generated image in millionths of a US dollar. */
  imageMicros: number
}

/** Config as written in cordis.yml. Only `environment` is required. */
export type ConfigInput = Pick<Config, 'environment'> & Partial<Omit<Config, 'environment'>>

const positiveInt = (): z<number, number> => z.number().step(1).min(1)

/** Loader config schema. */
export const Config: z<ConfigInput, Config> = z.object({
  environment: z.string().required(),
  providerId: z.string().default('comfyui'),
  host: z.string().default('127.0.0.1'),
  port: positiveInt().max(65535).default(8188),
  relayCommand: z.string().default('node'),
  relayGraceMs: positiveInt().default(2000),
  maxConnections: positiveInt().max(64).default(4),
  templateDirectory: z.union([z.const(undefined), z.string()]),
  pollIntervalMs: positiveInt().min(50).default(1000),
  requestTimeoutMs: positiveInt().max(2 ** 31 - 1).default(60_000),
  jobTimeoutMs: positiveInt().max(2 ** 31 - 1).default(600_000),
  maxOutputBytes: positiveInt().default(64 * 1024 * 1024),
  maxUploadBytes: positiveInt().default(32 * 1024 * 1024),
  imageMicros: z.number().step(1).min(0).default(0),
})

const KNOWN_KEYS = [
  'environment', 'providerId', 'host', 'port', 'relayCommand', 'relayGraceMs', 'maxConnections', 'templateDirectory',
  'pollIntervalMs', 'requestTimeoutMs', 'jobTimeoutMs', 'maxOutputBytes', 'maxUploadBytes', 'imageMicros',
]

/**
 * Enforce the relay's destination before it can open a connection.
 * @param host - proposed server address.
 * @throws Error if the address is not a supported loopback literal.
 */
export function assertLoopbackHost(host: string): void {
  if (host !== '127.0.0.1' && host !== '::1') {
    throw new Error('media-comfyui: `host` must be the environment loopback address 127.0.0.1 or ::1.')
  }
}

/**
 * Refuse settings the schema would silently keep or that cannot reach a server.
 * @param config - schema output.
 * @returns the same settings, frozen.
 * @throws Error naming the offending key.
 */
export function resolveConfig(config: Config): Readonly<Config> {
  const unknownKey = Object.keys(config).find(key => !KNOWN_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`media-comfyui: unknown config key "${unknownKey}"`)
  if (config.environment.trim().length === 0) {
    throw new Error('media-comfyui: `environment` is required. Name the environment that runs the ComfyUI server.')
  }
  for (const field of ['providerId', 'relayCommand'] as const) {
    if (config[field].trim().length === 0) throw new Error(`media-comfyui: \`${field}\` must not be empty.`)
  }
  assertLoopbackHost(config.host)
  if (config.templateDirectory !== undefined && !isAbsolute(config.templateDirectory)) {
    throw new Error('media-comfyui: `templateDirectory` must be an absolute path.')
  }
  if (config.pollIntervalMs >= config.jobTimeoutMs) {
    throw new Error('media-comfyui: `pollIntervalMs` must be shorter than `jobTimeoutMs`.')
  }
  return Object.freeze(Object.assign({}, config))
}
