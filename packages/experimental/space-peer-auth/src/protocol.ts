/** Shared route names for Space-scoped unary Remote calls. */

/** Exact Remote endpoints a Space peer can invoke through this carrier. */
export const residentProfileEndpoints = [
  'residentProfile/getProfile',
  'residentProfile/listFacts',
  'residentProfile/correctFact',
  'residentProfile/draftCharter',
] as const

/** Exact route that exchanges a Space login for a connection proof. */
export const spacePeerBindRoute = '/api/space-peer.bind'

/** Exact route that ends a bound peer. */
export const spacePeerUnbindRoute = '/api/space-peer.unbind'

/** Header carrying the scoped proof outside the Remote envelope. */
export const spacePeerProofHeader = 'x-dsh-space-peer-proof'

/** Lowercase hex wire format for the 32-byte connection proof. */
export const spacePeerProofPattern = /^[a-f0-9]{64}$/
