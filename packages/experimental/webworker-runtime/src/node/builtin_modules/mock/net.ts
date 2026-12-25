/**
 * `node:net` for the worker. Nothing accepts or dials a socket here: the fake
 * HTTP server never emits `upgrade`, so only the address predicates, `BlockList`
 * and a constructible-but-loud Socket work.
 */

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/
const IPV6 = /^[0-9a-f:]+$/i

/** Constructible placeholder: the WebSocket upgrade path never runs in the worker. */
export class Socket {
  /**
   * Sockets are never written to; reaching this means an upgrade path activated.
   * @returns Never — it throws naming the unavailable member.
   */
  write(): never {
    throw new Error('web-preview: node:net Socket.write is not available in the worker host')
  }

  /**
   * Counterpart of {@link write}.
   * @returns Never — it throws naming the unavailable member.
   */
  end(): never {
    throw new Error('web-preview: node:net Socket.end is not available in the worker host')
  }

  /** Teardown is accepted so disposal paths stay quiet. */
  destroy(): void {
    // No resource was ever held.
  }
}

/**
 * Whether a string is an IPv4 literal.
 * @param value - candidate.
 * @returns true for dotted-quad literals.
 */
export function isIPv4(value: string): boolean {
  return IPV4.test(value) && value.split('.').every(part => Number(part) <= 255)
}

/**
 * Whether a string is an IPv6 literal.
 * @param value - candidate.
 * @returns true for colon-hex literals.
 */
export function isIPv6(value: string): boolean {
  // An IPv4 tail stands for the last two groups.
  const tail = value.slice(value.lastIndexOf(':') + 1)
  const groups = tail.includes('.') && isIPv4(tail) ? `${value.slice(0, -tail.length)}0:0` : value
  return value.includes(':') && IPV6.test(groups)
}

/**
 * IP family of a literal.
 * @param value - candidate.
 * @returns 4, 6, or 0 when it is not an IP literal.
 */
export function isIP(value: string): number {
  if (isIPv4(value)) return 4
  if (isIPv6(value)) return 6
  return 0
}

/**
 * TCP listening is the fake HTTP server's business; a bare net server is unreachable.
 * @returns Never — it throws naming the unavailable member.
 */
export function createServer(): never {
  throw new Error('web-preview: node:net.createServer is not available in the worker host')
}

/**
 * Outbound connections have no carrier in a worker.
 * @returns Never — it throws naming the unavailable member.
 */
export function connect(): never {
  throw new Error('web-preview: node:net.connect is not available in the worker host')
}

/** Address families `BlockList` names. */
export type IPVersion = 'ipv4' | 'ipv6'

/** `::ffff:0:0`, where IPv6 carries IPv4 addresses. */
const MAPPED = 0xffffn << 32n

/** The 128-bit value of an address; IPv4 is stored in its IPv4-mapped IPv6 form, so one rule matches both. */
function addressValue(address: string, type: IPVersion): bigint {
  const family = isIP(address)
  if (family !== (type === 'ipv4' ? 4 : 6)) {
    throw Object.assign(new TypeError(`Invalid ${type} address: ${address}`), { code: 'ERR_INVALID_ARG_VALUE' })
  }
  const dotted = (text: string): bigint => text.split('.').reduce((value, part) => (value << 8n) | BigInt(part), 0n)
  if (type === 'ipv4') return MAPPED | dotted(address)
  const groups = (text: string): bigint[] => text === '' ? [] : text.split(':').flatMap((part) => {
    if (!part.includes('.')) return [BigInt(`0x${part}`)]
    const tail = dotted(part)
    return [tail >> 16n, tail & 0xffffn]
  })
  const [head = '', tail] = address.split('::')
  const left = groups(head)
  const right = groups(tail ?? '')
  const filled = [...left, ...new Array<bigint>(Math.max(0, 8 - left.length - right.length)).fill(0n), ...right]
  return filled.reduce((value, group) => (value << 16n) | group, 0n)
}

/** Node's address block list: single addresses, ranges and subnets. */
export class BlockList {
  readonly #ranges: (readonly [bigint, bigint])[] = []

  /**
   * Block one address.
   * @param address - Blocked address.
   * @param type - Its family.
   */
  addAddress(address: string, type: IPVersion = 'ipv4'): void {
    const value = addressValue(address, type)
    this.#ranges.push([value, value])
  }

  /**
   * Block every address from one to another.
   * @param start - First blocked address.
   * @param end - Last blocked address.
   * @param type - Their family.
   */
  addRange(start: string, end: string, type: IPVersion = 'ipv4'): void {
    const range = [addressValue(start, type), addressValue(end, type)] as const
    if (range[0] > range[1]) throw Object.assign(new TypeError('start must come before end'), { code: 'ERR_INVALID_ARG_VALUE' })
    this.#ranges.push(range)
  }

  /**
   * Block the addresses of a subnet.
   * @param network - Network address.
   * @param prefix - Leading bits that select the network.
   * @param type - Its family.
   */
  addSubnet(network: string, prefix: number, type: IPVersion = 'ipv4'): void {
    const width = type === 'ipv4' ? 32 : 128
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > width) {
      throw Object.assign(new RangeError(`prefix must be between 0 and ${String(width)}`), { code: 'ERR_OUT_OF_RANGE' })
    }
    const host = (1n << BigInt(width - prefix)) - 1n
    const value = addressValue(network, type)
    this.#ranges.push([value & ~host, value | host])
  }

  /**
   * Test an address against every rule.
   * @param address - Address to test.
   * @param type - Its family.
   * @returns Whether a rule covers it; a malformed address is not covered.
   */
  check(address: string, type: IPVersion = 'ipv4'): boolean {
    if (isIP(address) !== (type === 'ipv4' ? 4 : 6)) return false
    const value = addressValue(address, type)
    return this.#ranges.some(([start, end]) => value >= start && value <= end)
  }
}

/** CommonJS interop marker: the worker loader hands `default` to default imports (see ./builtins.ts). */
export const __esModule = true

/**
 * The `node:net` declarations this module stands in for. `Socket` keeps this
 * module's own class: Node declares it as a duplex stream, and a placeholder
 * that holds no connection has no stream state to expose.
 */
type NodeFace = Partial<Omit<typeof import('node:net'), 'Socket' | 'BlockList'>> & Record<'Socket' | 'BlockList', unknown>

/** CommonJS default export: the members `require()` hands a caller of this module. */
export default { Socket, BlockList, isIP, isIPv4, isIPv6, createServer, connect } satisfies NodeFace
