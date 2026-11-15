/**
 * Loader configuration of the app center. Limits and the settings entry id are ordinary config.
 * The two lists are volatile so the Host owner can edit them without remounting the plugin.
 */

import type { Volatile } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { McpActionClass, McpServerPolicy, SyncFieldPolicy } from './policy.ts'
import { ACTION_CLASSES } from './policy.ts'

/** MCP and sync caps, plus the two live lists. */
export interface AppCenterSection {
  /** Most MCP server rows. */
  readonly maxServers: number
  /** Most resident ids on one MCP server. */
  readonly maxResidents: number
  /** Most external-tool field rows. */
  readonly maxSyncFields: number
  /** Profile entry id of this plugin when the loader entry id is not the settings namespace. */
  readonly settingsNamespace: string | undefined
  /** Live MCP policy. Connection secrets stay on the MCP client. */
  readonly mcpServers: Volatile<McpServerPolicy[]>
  /** Live owning-side declarations. No sync engine reads them. */
  readonly syncFields: Volatile<SyncFieldPolicy[]>
}

/** Plugin configuration slice owned by the app center. */
export interface AppCenterControllerConfig {
  /** App center limits and live lists. */
  readonly appCenter: AppCenterSection
}

const identifier = z.string().pattern(/^[A-Za-z0-9._-]{1,64}$/)
const actionClass = z.union(ACTION_CLASSES.map(value => z.const(value)))

/** Loader config of this controller. Every limit has a default. A missing `appCenter` object uses those defaults. */
export const Config = z.object({
  appCenter: z.object({
    maxServers: z.number().step(1).min(1).max(200).default(32),
    maxResidents: z.number().step(1).min(1).max(64).default(24),
    maxSyncFields: z.number().step(1).min(1).max(200).default(64),
    settingsNamespace: z.union([z.string().pattern(/^\S+$/), z.const(undefined)]),
    mcpServers: z.array(z.object({
      serverName: z.string().pattern(/^[A-Za-z0-9_-]{1,32}$/).required(),
      actionClass: actionClass.default('external-send' satisfies McpActionClass),
      allowedResidents: z.array(identifier).default([]),
    })).default([]).volatile(),
    syncFields: z.array(z.object({
      tool: identifier.required(),
      field: identifier.required(),
      owner: z.union([z.const('space'), z.const('external')]).required(),
    })).default([]).volatile(),
  }).default({}),
})
