import type { Duplex, Readable, Writable } from 'node:stream'

/** One relay route: a loopback port forwarded to a Unix socket. */
export interface RelayRoute {
  /** `'tcp'` copies streams; `'dns'` maps UDP datagrams to length-prefixed stream messages. */
  readonly kind: 'tcp' | 'dns'
  /** Loopback port. */
  readonly port: number
  /** Absolute Unix socket path. */
  readonly socket: string
}

/**
 * Parse `<kind>:<port>=<socket path>` route arguments.
 * @param argv - route arguments.
 * @returns the routes.
 * @throws Error when none is given or one is malformed.
 */
export function parseRoutes(argv: readonly string[]): RelayRoute[]

/** Options accepted by {@link startRelay}. */
export interface StartRelayOptions {
  /** Idle timeout in milliseconds before a TCP relay pair is closed. */
  readonly tcpIdleTimeoutMs?: number | undefined
  /** Replaces the Unix-socket connection of a route; returning `undefined` refuses the connection. Receives the route and its index. */
  readonly connect?: ((route: RelayRoute, index: number) => Duplex | undefined) | undefined
}

/** Running relay handle returned by {@link startRelay}. */
export interface RelayHandle {
  /** Bound loopback ports in route order. */
  readonly ports: readonly number[]
  /** Stop every listener and active connection. */
  close(): Promise<void>
}

/**
 * Start every route on 127.0.0.1. Port `0` lets the operating system assign an ephemeral port, reported in `ports`.
 * @param routes - routes to serve.
 * @param options - optional TCP idle timeout override.
 * @returns handle exposing bound ports and whose `close()` stops every listener and connection.
 */
export function startRelay(routes: readonly RelayRoute[], options?: StartRelayOptions): Promise<RelayHandle>

/** Frame types of the tunnel protocol. */
export interface TunnelFrameTypes {
  /** Relay to Host: open a stream; payload is the route index (2 bytes, big-endian). */
  readonly OPEN: 1
  /** Either direction: stream bytes. */
  readonly DATA: 2
  /** Either direction: the sender writes no more. */
  readonly END: 3
  /** Either direction: abort the stream. */
  readonly RESET: 4
  /** Either direction: consumed bytes (4 bytes, big-endian) returned as credit. */
  readonly WINDOW: 5
  /** Relay to Host: every listener is bound; id 0. */
  readonly READY: 6
}

/**
 * Encode one tunnel frame: type (1 byte), stream id (4 bytes), payload length (4 bytes), payload.
 * @param type - frame type.
 * @param id - stream id; 0 for READY.
 * @param payload - at most 16384 bytes.
 * @returns the encoded frame.
 */
export function encodeFrame(type: number, id: number, payload?: Buffer): Buffer

/** Incremental frame parser. */
export class FrameDecoder {
  /**
   * Feed bytes and report each complete frame.
   * @param chunk - received bytes.
   * @param onFrame - called once per complete frame.
   * @returns a problem description when a frame announces a payload over the maximum, otherwise `undefined`.
   */
  push(chunk: Buffer, onFrame: (type: number, id: number, payload: Buffer) => void): string | undefined
}

/** Options accepted by {@link startTunnelRelay}. */
export interface StartTunnelRelayOptions {
  /** Carries frames from the Host. */
  readonly input: Readable
  /** Carries frames to the Host. */
  readonly output: Writable
  /** Maximum open streams. */
  readonly maxStreams: number
  /** DATA bytes each side may have outstanding per stream. */
  readonly windowBytes: number
  /** Idle timeout in milliseconds before a TCP stream is closed. */
  readonly tcpIdleTimeoutMs?: number | undefined
}

/** Running tunnel relay returned by {@link startTunnelRelay}. */
export interface TunnelRelayHandle extends RelayHandle {
  /** Resolves when the input ended or carried a malformed frame. */
  readonly closed: Promise<void>
}

/**
 * Serve the routes over a framed tunnel on `input` and `output` instead of Unix sockets.
 * @param routes - routes to serve; the socket path is carried by the Host's own table, not on the wire.
 * @param options - streams, limits, and idle timeout.
 * @returns handle once every listener is bound and the READY frame was sent.
 */
export function startTunnelRelay(routes: readonly RelayRoute[], options: StartTunnelRelayOptions): Promise<TunnelRelayHandle>

/**
 * Parse the arguments that follow `--tunnel`: `--max-streams=<n> --window=<bytes>` and then the routes.
 * @param argv - arguments after `--tunnel`.
 * @returns limits and the unparsed route arguments.
 * @throws Error when a limit is missing, out of order, or too small.
 */
export function parseTunnelArguments(argv: readonly string[]): { maxStreams: number; windowBytes: number; routes: string[] }

/** Frame types of the tunnel protocol. */
export const FRAME: TunnelFrameTypes
/** Bytes of a frame header. */
export const FRAME_HEADER_BYTES: 9
/** Largest DATA payload and largest payload of any frame, in bytes. */
export const FRAME_MAX_PAYLOAD_BYTES: 16384
