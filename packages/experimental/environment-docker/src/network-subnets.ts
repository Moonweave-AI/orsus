/**
 * Subnets of the per-environment internal networks. Each network gets one small IPv4 subnet of a configured private
 * range, so the number of networks on one Engine is not bounded by the Engine's default address pools.
 * @module @moonweaveai/orsus-experimental-environment-docker/network-subnets
 */

import { EnvironmentError, type EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type { EngineClient } from './engine.ts'
import { EngineError } from './errors.ts'
import type { DockerSpec } from './types.ts'

/** One IPv4 block, as inclusive numeric bounds. */
export interface Ipv4Block {
  /** Lowest address of the block. */
  readonly first: number
  /** Highest address of the block. */
  readonly last: number
  /** Prefix length. */
  readonly prefix: number
}

const CIDR = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/u

/** How the Engines word a refusal of a subnet that another network or a Host route already uses. */
const OVERLAP = /overlap|subnet \S+ (?:is )?already (?:being used|in use|used)/iu

/**
 * Parse an IPv4 block in CIDR notation; address bits below the prefix are dropped.
 * @param text - for example `10.213.0.0/16`.
 * @returns the block, or `undefined` when `text` is not IPv4 CIDR.
 */
export function parseIpv4Block(text: string): Ipv4Block | undefined {
  const match = CIDR.exec(text)
  if (match === null) return undefined
  const octets = match.slice(1, 5).map(Number)
  const prefix = Number(match[5])
  if (prefix > 32 || octets.some(octet => octet > 255)) return undefined
  const address = octets.reduce((value, octet) => value * 256 + octet, 0)
  const size = 2 ** (32 - prefix)
  const first = address - (address % size)
  return { first, last: first + size - 1, prefix }
}

/**
 * Write a block in CIDR notation.
 * @param block - block to write.
 * @returns the lowest address and the prefix length.
 */
export function formatIpv4Block(block: Ipv4Block): string {
  const octets = [24, 16, 8, 0].map(shift => Math.floor(block.first / 2 ** shift) % 256)
  return `${octets.join('.')}/${block.prefix}`
}

/**
 * Find the lowest subnet of a range that touches no used block.
 * @param range - range to take the subnet from.
 * @param prefix - prefix length of the subnet, at least the range's own.
 * @param used - blocks already taken, in any order; they may lie outside the range.
 * @returns the free subnet, or `undefined` when the range is full.
 */
export function freeSubnet(range: Ipv4Block, prefix: number, used: readonly Ipv4Block[]): Ipv4Block | undefined {
  const size = 2 ** (32 - prefix)
  let first = range.first
  for (const block of [...used].sort((a, b) => a.first - b.first)) {
    if (block.last < first) continue
    if (block.first > first + size - 1) break
    first = Math.ceil((block.last + 1) / size) * size
  }
  return first + size - 1 <= range.last ? { first, last: first + size - 1, prefix } : undefined
}

/** Inputs of {@link createSubnettedNetwork}. */
export interface SubnettedNetworkPlan {
  /** Range, subnet prefix length, and try limit. */
  readonly docker: Pick<DockerSpec, 'networkSubnetRange' | 'networkSubnetPrefix' | 'networkSubnetAttempts'>
  /** Environment the network belongs to, named in failures. */
  readonly id: EnvironmentId
  /** Network name. */
  readonly name: string
  /** Labels to set. */
  readonly labels: Readonly<Record<string, string>>
  /** Subnets that other creations of this provider are requesting now; this call adds and removes its own. */
  readonly reserved: Set<Ipv4Block>
  /** Called when a creation request ends without the Engine's answer, so the network may exist. */
  readonly mayExist: () => void
  /** Cancels the creation. */
  readonly signal?: AbortSignal | undefined
}

/**
 * Create the internal network of an environment on a free subnet of the configured range. A subnet the Engine refuses
 * as overlapping is skipped and the next free one is requested, up to `networkSubnetAttempts` requests.
 * @param engine - Engine client.
 * @param plan - range settings, network name and labels, and cancellation.
 * @throws EnvironmentError `ENVIRONMENT_CAPACITY` when the range has no free subnet or every try was refused as
 *   overlapping.
 * @throws EngineError when the Engine fails for any other reason.
 */
export async function createSubnettedNetwork(engine: EngineClient, plan: SubnettedNetworkPlan): Promise<void> {
  const { networkSubnetRange, networkSubnetPrefix, networkSubnetAttempts } = plan.docker
  // Configuration load accepts only a range that parses.
  const range = parseIpv4Block(networkSubnetRange) as Ipv4Block
  const full = (reason: string, cause?: unknown): EnvironmentError => new EnvironmentError(
    `Docker environment '${plan.id}' got no network: ${reason}. Remove environments that are no longer needed, set \`networkSubnetRange\` to a wider or unused private range, or raise \`networkSubnetPrefix\` to make each subnet smaller.`,
    'ENVIRONMENT_CAPACITY',
    { environmentId: plan.id, provider: 'docker', ...(cause === undefined ? {} : { cause }) },
  )
  const refused: Ipv4Block[] = []
  for (let attempt = 1; ; attempt++) {
    const listed = (await engine.listNetworkSubnets(plan.signal)).flatMap(text => parseIpv4Block(text) ?? [])
    const subnet = freeSubnet(range, networkSubnetPrefix, [...listed, ...refused, ...plan.reserved])
    if (subnet === undefined) throw full(`no free /${networkSubnetPrefix} subnet is left in ${networkSubnetRange}`)
    plan.reserved.add(subnet)
    try {
      await engine.createInternalNetwork(plan.name, plan.labels, formatIpv4Block(subnet), plan.signal)
      return
    } catch (error: unknown) {
      if (!(error instanceof EngineError) || error.kind !== 'api') {
        plan.mayExist()
        throw error
      }
      if (!OVERLAP.test(String(error.detail))) throw error
      if (attempt >= networkSubnetAttempts) {
        throw full(`the container engine refused ${attempt} subnets of ${networkSubnetRange} as overlapping`, error)
      }
      refused.push(subnet)
    } finally {
      plan.reserved.delete(subnet)
    }
  }
}
