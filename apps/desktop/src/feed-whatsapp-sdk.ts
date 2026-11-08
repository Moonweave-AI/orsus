/** Load the packaged WhatsApp Web browser SDK as source for a feed worker. */
import { readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const maxSdkBytes = 1024 * 1024

/**
 * Resolve the pinned package's browser bundle through the same dependency tree as the worker.
 * @returns JavaScript for the WhatsApp page. Missing or oversized assets reject the read.
 */
export async function readBundledWhatsAppSdk(): Promise<string> {
  const path = require.resolve('@wppconnect/wa-js')
  const info = await stat(path)
  if (!info.isFile() || info.size === 0 || info.size > maxSdkBytes) {
    throw new Error('Invalid bundled WhatsApp Web SDK')
  }
  return readFile(path, 'utf8')
}
