/** Model-visible parameter and result schemas of the `environment` tool. */

import type { ParameterSchemaSpec } from '@moonweaveai/orsus-tools'
import {
  ENVIRONMENT_ACTIONS,
  ENVIRONMENT_CHANGE_KINDS,
  ENVIRONMENT_TAKEOVER_SURFACES,
  ENVIRONMENT_TARGET_KINDS,
} from './request.ts'

/** Parameters of the `environment` tool; which fields an action needs is stated in the tool description. */
export const ENVIRONMENT_PARAMETERS = {
  action: {
    type: 'string', required: true, enum: ENVIRONMENT_ACTIONS,
    description: 'What to do: status, snapshot, restore, request_change, or forward_port.',
  },
  label: { type: 'string', description: 'snapshot: name of the snapshot. Defaults to a timestamped name.' },
  snapshotId: { type: 'string', description: 'restore: id of a snapshot listed by status.' },
  change: {
    type: 'string', enum: ENVIRONMENT_CHANGE_KINDS,
    description: 'request_change: widen_network, add_gpu, change_image, or switch_target.',
  },
  takeover: {
    type: 'string', enum: ENVIRONMENT_TAKEOVER_SURFACES,
    description: 'request_change: browser asks a human to take over the browser, for example to sign in; use it instead of change.',
  },
  domains: { type: 'array', items: { type: 'string' }, description: 'request_change widen_network: host names or wildcard patterns to allow.' },
  gpus: { type: 'integer', description: 'request_change add_gpu: total GPU count wanted.' },
  image: { type: 'string', description: 'request_change change_image: digest-pinned image reference, name@sha256:<digest>.' },
  target: {
    type: 'string', enum: ENVIRONMENT_TARGET_KINDS,
    description: 'request_change switch_target: destination execution target (host, container, or ssh).',
  },
  sshProfile: {
    type: 'string',
    description: 'request_change switch_target (when target is ssh): SSH profile id or alias listed by status.',
  },
  reason: { type: 'string', description: 'request_change: why the change or takeover is needed; shown to the person who approves it.' },
  port: { type: 'integer', description: 'forward_port: TCP port a server listens on inside the environment.' },
  close: { type: 'boolean', description: 'forward_port: close the forward of this port instead of opening it.' },
} as const satisfies ParameterSchemaSpec

/** Result of the tool: the fields depend on the action, and `action` names which one answered. */
export const ENVIRONMENT_OUTPUT = {
  type: 'object',
  additionalProperties: true,
  properties: { action: { type: 'string', required: true } },
} as const
