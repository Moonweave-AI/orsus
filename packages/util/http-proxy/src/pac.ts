/**
 * The simple case of a proxy auto-configuration (PAC) file: every proxy it names is one and the same. The script is
 * read as text and never executed; its conditions are not applied.
 * @module @moonweaveai/orsus-http-proxy/pac
 */
import { readFile } from 'node:fs/promises'
// Namespace imports, so that the browser-worker runtime's partial modules still load this one.
import * as http from 'node:http'
import type { IncomingMessage } from 'node:http'
import * as https from 'node:https'
import { fileURLToPath } from 'node:url'

/** Largest PAC file read, far above the common domain lists. */
const MAX_PAC_BYTES = 4 * 1024 * 1024

/** Reads the text of the PAC file at one configured address. */
export type ReadPac = (url: string) => Promise<string>

/**
 * Read a PAC file from a `file:`, `http:` or `https:` address, directly rather than through a proxy.
 * @param url - configured address.
 * @returns the file text.
 * @throws Error when it cannot be read within two seconds or is too large.
 */
export const readPacFile: ReadPac = async (url) => {
  const address = new URL(url)
  if (address.protocol === 'file:') return await readFile(fileURLToPath(address), 'utf8')
  const get = address.protocol === 'https:' ? https.get : http.get
  const signal = AbortSignal.timeout(2000)
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(address, { agent: false, signal }, resolve).once('error', reject)
  })
  if (response.statusCode !== 200) {
    response.destroy()
    throw new Error('The PAC address did not return a file.')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response) {
    if (!Buffer.isBuffer(chunk) || (size += chunk.length) > MAX_PAC_BYTES) throw new Error('The PAC file is too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * The one proxy a PAC file sends traffic to.
 * @param script - PAC file text.
 * @returns its URL, `direct` when the file only ever answers `DIRECT`, or undefined when the choice needs the script.
 */
export function singlePacProxy(script: string): string | undefined {
  const code = script.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu, '')
  const found = new Map<string, string>()
  for (const [, keyword, target] of code.matchAll(/["';]\s*(PROXY|HTTPS|SOCKS5|SOCKS)\s+([\w.\-[\]:]+:\d+)/giu)) {
    const kind = (keyword ?? '').toUpperCase()
    const scheme = kind === 'PROXY' ? 'http' : kind === 'HTTPS' ? 'https' : 'socks5h'
    // Proxy apps list the same port as HTTP and SOCKS; the first mention wins.
    const endpoint = (target ?? '').toLowerCase()
    if (!found.has(endpoint)) found.set(endpoint, `${scheme}://${endpoint}`)
  }
  if (found.size === 1) return [...found.values()][0]
  return found.size === 0 && /["']\s*DIRECT\b/iu.test(code) ? 'direct' : undefined
}
