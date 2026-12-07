/**
 * Bounded response body reading shared by the scholar and Zotero transports.
 * @module @moonweaveai/cantilune-experimental-scholar/body
 */

/**
 * Read a response body up to a size limit.
 * @param response - the response whose body is read; its stream is cancelled when the limit is exceeded.
 * @param maxBytes - largest body to accept, checked against `content-length` first and then while streaming.
 * @param tooLarge - builds the failure for a body above the limit.
 * @param failed - builds the failure for a stream that errors before the body ends.
 * @returns the body bytes.
 * @throws the errors that `tooLarge` and `failed` build.
 */
export async function readBoundedBody(
  response: Response,
  maxBytes: number,
  tooLarge: () => Error,
  failed: (error: unknown) => Error,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'))
  if (declared > maxBytes) {
    await response.body?.cancel()
    throw tooLarge()
  }
  const chunks: Uint8Array[] = []
  let total = 0
  let exceeded = false
  try {
    if (response.body !== null) {
      for await (const chunk of response.body) {
        total += chunk.byteLength
        if (total > maxBytes) {
          exceeded = true
          break
        }
        chunks.push(chunk)
      }
    }
  } catch (error: unknown) {
    throw failed(error)
  }
  if (exceeded) throw tooLarge()
  const body = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}
