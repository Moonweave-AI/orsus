/** Client for the DNS forwarder's Unix socket: one DNS message with the two-byte length prefix of RFC 1035 section 4.2.2. */

import { connect as netConnect } from 'node:net'

/**
 * Send one DNS query and read its reply.
 * @param socketPath - DNS forwarder Unix socket.
 * @param packet - DNS query packet without the length prefix.
 * @returns the reply packet without its length prefix; rejects when the connection closes before a whole reply arrives.
 */
export async function askDnsSocket(socketPath: string, packet: Buffer): Promise<Buffer> {
  return await new Promise<Buffer>((resolve, reject) => {
    const socket = netConnect({ path: socketPath }, () => {
      const frame = Buffer.alloc(2 + packet.length)
      frame.writeUInt16BE(packet.length, 0)
      packet.copy(frame, 2)
      socket.write(frame)
    })
    let pending: Buffer = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk])
      if (pending.length < 2 || pending.length < 2 + pending.readUInt16BE(0)) return
      socket.destroy()
      resolve(pending.subarray(2, 2 + pending.readUInt16BE(0)))
    })
    socket.once('close', () => { reject(new Error('DNS socket closed before a reply')) })
    socket.once('error', reject)
  })
}
