/** Current BeReal login and refresh protobufs over the installed Host HTTP/2-capable dispatcher. */
import protobuf from 'protobufjs'
import { z } from 'zod'
import { FeedAccountError, accountHttpError } from '../../account-errors.ts'

const origin = 'https://ogma-l7.bereal.com'
const methods = {
  state: '/public.home.v2.StateService/GetMyState',
  home: '/public.home.v2.FeedService/GetHomeFeed',
  identity: '/public.auth.v2.IdentityVerificationService/FindIdentityVerificationByPhoneNumber',
  login: '/public.auth.v2.PhoneVerificationService/IssueTokenByPhoneNumber',
  refresh: '/public.auth.v2.TokenService/RefreshToken',
} as const
const root = protobuf.Root.fromJSON({ nested: {
  Identity: { fields: { phoneVerifiedToken: { type: 'string', id: 1 }, phoneNumber: { type: 'string', id: 2 } } },
  IdentityReply: { fields: { hasVerificationOngoing: { type: 'bool', id: 1 }, selfieVerificationId: { type: 'string', id: 2 } } },
  Token: { fields: { tokenType: { type: 'string', id: 1 }, accessToken: { type: 'string', id: 2 },
    expiresIn: { type: 'int64', id: 3 }, refreshToken: { type: 'string', id: 4 }, scope: { type: 'string', id: 5 } } },
  Login: { fields: { flow: { type: 'int32', id: 1 }, phoneNumber: { type: 'string', id: 2 },
    phoneVerifiedToken: { type: 'string', id: 3 }, stableDeviceId: { type: 'string', id: 4 }, clientId: { type: 'string', id: 5 },
    phoneVerificationId: { type: 'string', id: 6 }, deviceRegion: { type: 'string', id: 7 } } },
  Signup: { fields: { minimumSignupAge: { type: 'int32', id: 1 }, shouldBlockUnderage: { type: 'bool', id: 2 } } },
  LoginReply: { fields: { isVerificationRequired: { type: 'bool', id: 1 }, phoneVerificationId: { type: 'string', id: 2 },
    userId: { type: 'string', id: 3 }, token: { type: 'Token', id: 4 }, options: { type: 'int32', id: 5, rule: 'repeated' },
    hasProfile: { type: 'bool', id: 6 }, geoCountryCode: { type: 'string', id: 7 }, signupRequirements: { type: 'Signup', id: 8 } } },
  Refresh: { fields: { refreshToken: { type: 'string', id: 1 }, clientId: { type: 'string', id: 2 }, clientSecret: { type: 'string', id: 3 } } },
} })
const credential = z.string().min(20).max(16384).refine(value => !/[\u0000-\u0020\u007f]/u.test(value))
const token = z.object({ tokenType: z.string().refine(value => value.toLowerCase() === 'bearer'), accessToken: credential,
  expiresIn: z.number().int().positive().max(31_536_000), refreshToken: credential })
const loginReply = z.object({ isVerificationRequired: z.boolean(), phoneVerificationId: z.string(),
  userId: z.string(), token: token.nullable(), hasProfile: z.boolean(),
  signupRequirements: z.object({ minimumSignupAge: z.number().int(), shouldBlockUnderage: z.boolean() }).nullable() })
const identityReply = z.object({ hasVerificationOngoing: z.boolean(), selfieVerificationId: z.string() })

/** Fixed unary RPC request; the caller supplies cancellation and the existing response bound. */
export interface BeRealNativeRpcRequest {
  readonly method: typeof methods[keyof typeof methods]
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
  readonly signal: AbortSignal
  readonly maxResponseBytes: number
}

/** Host transport returning one decompressed protobuf message after successful final gRPC status. */
export type BeRealNativeRpcTransport = (input: BeRealNativeRpcRequest) => Promise<Uint8Array>

/** Dispatch one fixed provider RPC through the process's installed proxy policy.
 * @param input - Exact provider method, protobuf, metadata, cancellation and response limit.
 * @returns The single unary protobuf response; HTTP or gRPC errors never return a message.
 */
export const requestBeRealNativeRpc: BeRealNativeRpcTransport = async (input) => {
  input.signal.throwIfAborted()
  const frame = Buffer.alloc(5 + input.body.length)
  frame.writeUInt32BE(input.body.length, 1)
  frame.set(input.body, 5)
  const { request } = await import('undici')
  const response = await request(`${origin}${input.method}`, { method: 'POST', signal: input.signal, body: frame,
    idempotent: false, headers: { ...input.headers, 'content-type': 'application/grpc', te: 'trailers',
      'grpc-accept-encoding': 'identity' } })
  try {
    if (response.statusCode !== 200) throw new FeedAccountError(accountHttpError(response.statusCode))
    if (!response.headers['content-type']?.toString().startsWith('application/grpc')) throw new FeedAccountError('protocol')
    if (response.headers['grpc-encoding'] && response.headers['grpc-encoding'] !== 'identity') throw new FeedAccountError('protocol')
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response.body) {
      input.signal.throwIfAborted()
      if (!Buffer.isBuffer(chunk)) throw new FeedAccountError('protocol')
      size += chunk.length
      if (size > input.maxResponseBytes + 5) throw new FeedAccountError('protocol')
      chunks.push(chunk)
    }
    input.signal.throwIfAborted()
    const status = response.trailers['grpc-status'] ?? response.headers['grpc-status']
    if (status !== '0') {
      if (status === '16') throw new FeedAccountError('reconnect-required')
      if (status === '7') throw new FeedAccountError('denied')
      throw new FeedAccountError(status === '14' || status === '4' ? 'unavailable' : 'protocol')
    }
    const body = Buffer.concat(chunks, size)
    if (size < 5 || body[0] !== 0 || body.readUInt32BE(1) !== size - 5) throw new FeedAccountError('protocol')
    return body.subarray(5)
  } finally {
    response.body.destroy()
  }
}

/** Validated current token pair; expiresIn is seconds, not an epoch timestamp. */
export type BeRealNativeRpcToken = z.infer<typeof token>

/** Current existing-account login reply, including first-party verification and registration gates. */
export type BeRealNativeRpcLogin = z.infer<typeof loginReply>

/** Current identity gate and existing-account token operations; no account creation or OTP dispatch. */
export class BeRealNativeRpc {
  /** @param maxResponseBytes - Validated Feed response bound.
   * @param transport - Host unary carrier; omitted uses the installed process dispatcher.
   */
  constructor(private readonly maxResponseBytes: number, private readonly transport: BeRealNativeRpcTransport = requestBeRealNativeRpc) {}

  /** Check the current native identity-verification gate before exchanging a phone proof.
   * @param phoneNumber - Phone bound to the owner attempt.
   * @param phoneVerifiedToken - Exact check-code proof.
   * @param headers - Current metadata with truthful Host context.
   * @param signal - Attempt cancellation and deadline.
   * @returns Whether first-party identity verification is still required; errors never imply a completed gate.
   */
  async identity(phoneNumber: string, phoneVerifiedToken: string, headers: Readonly<Record<string, string>>,
    signal: AbortSignal): Promise<z.infer<typeof identityReply>> {
    return this.call('Identity', 'IdentityReply', methods.identity, { phoneVerifiedToken, phoneNumber }, headers, signal, identityReply)
  }

  /** Exchange the actual check-code phone proof using LOGIN=1.
   * @param phoneNumber - Phone bound to the owner attempt.
   * @param phoneVerifiedToken - Exact check-code proof, never the SMS code or Firebase token.
   * @param stableDeviceId - Persistent application installation identifier.
   * @param headers - Current compatibility metadata with truthful Host context.
   * @param signal - Attempt cancellation and deadline.
   * @param deviceRegion - Actual Host locale country when available; omitted when no country is known.
   * @returns Provider account and token fields, including all incomplete-login gates.
   */
  async login(phoneNumber: string, phoneVerifiedToken: string, stableDeviceId: string, headers: Readonly<Record<string, string>>,
    signal: AbortSignal, deviceRegion?: string): Promise<BeRealNativeRpcLogin> {
    return this.call('Login', 'LoginReply', methods.login, { flow: 1, phoneNumber, phoneVerifiedToken, stableDeviceId, clientId: 'android',
      ...(deviceRegion === undefined ? {} : { deviceRegion }) }, headers, signal, loginReply)
  }

  /** Rotate a token pair using the current native client identifier and secret.
   * @param refreshToken - Existing private refresh token.
   * @param clientSecret - Fixed current consumer protocol identifier.
   * @param headers - Current compatibility metadata with truthful Host context.
   * @param signal - Read epoch cancellation and deadline.
   * @returns Replacement pair; a missing new refresh token rejects the reply.
   */
  async refresh(refreshToken: string, clientSecret: string, headers: Readonly<Record<string, string>>,
    signal: AbortSignal): Promise<BeRealNativeRpcToken> {
    return this.call('Refresh', 'Token', methods.refresh, { refreshToken, clientId: 'android', clientSecret }, headers, signal, token)
  }

  private async call<T>(requestType: string, responseType: string, method: BeRealNativeRpcRequest['method'], values: object,
    headers: Readonly<Record<string, string>>, signal: AbortSignal, schema: z.ZodType<T>): Promise<T> {
    return callBeRealUnary({ root, requestType, responseType, values, schema }, this.transport,
      { method, headers, signal, maxResponseBytes: this.maxResponseBytes })
  }
}

/** Message types and reply validation of one BeReal unary operation. */
export interface BeRealUnaryMessages<T> {
  root: protobuf.Root
  requestType: string
  responseType: string
  values: object
  schema: z.ZodType<T>
}

/**
 * Send one protobuf unary request and validate its bounded reply.
 * @param messages - Protobuf types, request values, and reply schema.
 * @param transport - Host unary carrier.
 * @param request - Carrier request without its encoded body.
 * @returns The validated reply; oversized, undecodable, or invalid replies throw a protocol account error.
 */
export async function callBeRealUnary<T>(
  messages: BeRealUnaryMessages<T>, transport: BeRealNativeRpcTransport, request: Omit<BeRealNativeRpcRequest, 'body'>,
): Promise<T> {
  const codec = messages.root.lookupType(messages.requestType)
  const bytes = await transport({ ...request, body: codec.encode(codec.create(messages.values)).finish() })
  request.signal.throwIfAborted()
  if (bytes.length > request.maxResponseBytes) throw new FeedAccountError('protocol')
  let value: unknown
  try {
    const reply = messages.root.lookupType(messages.responseType)
    value = reply.toObject(reply.decode(bytes), { defaults: true, longs: Number })
  } catch (error) {
    void error // protobufjs reports malformed bytes with a library-specific message; the owner sees only `protocol`.
    throw new FeedAccountError('protocol')
  }
  const parsed = messages.schema.safeParse(value)
  if (!parsed.success) throw new FeedAccountError('protocol')
  return parsed.data
}
