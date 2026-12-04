/**
 * Transport decoration for Engines that cannot deliver Unix sockets to the Host.
 * @module @moonweaveai/dsh-experimental-environment-docker/admin-only
 */

import type { Socket } from 'node:net'
import type { HelperChannel, HelperTransport, SshStreamEndpoint } from '@moonweaveai/dsh-remote-helper'
import { DockerStreamsUnavailableError } from './errors.ts'

/**
 * Keep the administrative exec-stdio channel of `transport` and reject every data stream.
 * @param transport - exec-stdio transport of one environment.
 * @returns a transport whose channels fail `openStream` with {@link DockerStreamsUnavailableError}.
 */
export function withoutDataStreams(transport: HelperTransport): HelperTransport {
  return {
    kind: transport.kind,
    open: async (signal) => {
      const channel = await transport.open(signal)
      const adminOnly: HelperChannel = {
        input: channel.input,
        output: channel.output,
        ...(channel.socketRoot === undefined ? {} : { socketRoot: channel.socketRoot }),
        openStream: (_endpoint: SshStreamEndpoint, _signal?: AbortSignal): Promise<Socket> => {
          return Promise.reject(new DockerStreamsUnavailableError())
        },
        onClose: listener => channel.onClose(listener),
        close: () => channel.close(),
      }
      return adminOnly
    },
    close: () => transport.close(),
  }
}
