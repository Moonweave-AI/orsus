/** Concrete HelperTransport carriers for exec sessions and guest vsock, beside the SSH transport in `dsh-ssh`. */

export { awaitConnected } from './channel.ts'
export {
  EXEC_STDIO_GUEST_SOCKET_DIRECTORY,
  ExecStdioTransport,
  hostSocketPath,
  resolveExecStdioTransportConfig,
} from './exec-stdio.ts'
export type {
  ExecSession,
  ExecStdioTransportRequest,
  ExecStdioTransportSpec,
} from './exec-stdio.ts'
export {
  VsockTransport,
  hybridVsockDialer,
  resolveVsockTransportConfig,
  vsockPortFromEndpointPath,
} from './vsock.ts'
export type {
  VsockDialer,
  VsockTransportRequest,
  VsockTransportSpec,
} from './vsock.ts'
