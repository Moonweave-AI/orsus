/** Safe local copy for folder-session failures. Host messages can contain private paths. */
type FolderFailure =
  | 'signInFirst' | 'folderAccessDenied' | 'folderSessionForbidden' | 'folderSessionMissing'
  | 'folderSessionUnavailable' | 'folderSessionNotOpened' | 'folderSessionFailed'

/** A failed folder action whose message is a fixed locale key. */
export class FolderSessionError extends Error {
  constructor(readonly key: FolderFailure, cause?: unknown) {
    super(key, { cause })
  }
}

/**
 * Translate only known codes. SessionCreateError belongs to a separate Client bundle.
 * @param failure - A local refusal, a failed Space RPC or a rejected Session creation.
 * @returns Safe message key for the Files toast.
 */
export function folderSessionFailure(failure: unknown): FolderFailure {
  if (failure instanceof FolderSessionError) return failure.key
  const rpc = typeof failure === 'object' && failure !== null && 'rpcError' in failure ? failure.rpcError : failure
  const code = typeof rpc === 'object' && rpc !== null && 'code' in rpc ? rpc.code : undefined
  switch (code) {
    case 'session/project-forbidden':
    case 'space-project/forbidden':
    case 'space/forbidden':
    case 'gateway/forbidden':
      return 'folderSessionForbidden'
    case 'workspace/not-found':
    case 'workspace/invalid-path':
    case 'space-project/invalid-path':
      return 'folderSessionMissing'
    case 'session/workspace-attach-failed':
      return 'folderSessionNotOpened'
    default:
      return 'folderSessionFailed'
  }
}
