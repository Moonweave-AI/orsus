/** Many streams over one pair of byte streams. */
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { PassThrough, type Duplex } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { describe, expect, it, onTestFinished } from 'vitest'
import { StreamMux, serveStreamMux } from '../src/index.ts'

async function pair() {
  const directory = await mkdtemp('/tmp/orsus-mux-')
  const path = join(directory, 'echo')
  const server = createServer({ allowHalfOpen: true }, (socket) => { socket.pipe(socket) })
  await new Promise<void>((resolve) => { server.listen(path, resolve) })
  const up = new PassThrough()
  const down = new PassThrough()
  const helper = serveStreamMux(up, down)
  const client = new StreamMux(down, up)
  onTestFinished(async () => {
    client.close()
    helper.close()
    server.close()
    await rm(directory, { recursive: true, force: true })
  })
  return { directory, path, client, helper }
}

const roundTrip = (stream: Duplex, data: Buffer): Promise<Buffer> => {
  const received = buffer(stream)
  stream.end(data)
  return received
}

describe.skipIf(process.platform === 'win32')('stream mux', () => {
  it('carries large streams side by side, and one that is not read holds back only itself', async () => {
    const { path, client } = await pair()
    const large = Buffer.alloc(3 * 1024 * 1024, 7)
    const unread = client.open(path)
    unread.end(large)
    // Compared by `equals`: a deep comparison of megabytes takes seconds.
    expect((await roundTrip(client.open(path), large)).equals(large)).toBe(true)
    expect(await roundTrip(client.open(path), Buffer.from('small'))).toEqual(Buffer.from('small'))
    expect((await buffer(unread)).equals(large)).toBe(true)
  })

  it('keeps the administrative stream beside the data streams', async () => {
    const { client, helper } = await pair()
    client.control.write('ask')
    expect(String((await once(helper.control, 'data'))[0])).toBe('ask')
    helper.control.write('answer')
    expect(String((await once(client.control, 'data'))[0])).toBe('answer')
  })

  it('refuses a path that is not a socket, and ends every stream with the connection', async () => {
    const { directory, path, client, helper } = await pair()
    const file = join(directory, 'file')
    await writeFile(file, 'x')
    for (const refused of [file, `${directory}/../x`, 'relative']) {
      const stream = client.open(refused)
      stream.on('error', () => {})
      await once(stream.resume(), 'close')
    }
    const open = client.open(path)
    const ended = once(open.resume(), 'close')
    const control = once(client.control.resume(), 'end')
    helper.close()
    client.close()
    await Promise.all([ended, control])
    const late = client.open(path)
    const refused = await new Promise<Error>((resolve) => { late.once('error', resolve) })
    expect(refused.message).toBe('The helper connection is closed')
  })
})
