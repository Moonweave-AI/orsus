import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Absolute path of one space blob under the harness home.
 * @param storageKey - `spaces/{space}/blobs/{digest}`.
 * @returns the file path.
 */
export function spaceBlobPath(storageKey: string): string {
  const configured = process.env.CANTILUNE_HOME?.trim() || process.env.DSH_HOME?.trim()
  const home = configured !== undefined && configured !== '' ? configured : join(homedir(), '.cantilune')
  return join(home, storageKey)
}

/**
 * Write blob bytes before publishing their ledger row. Filesystem failures reject the upload.
 * @param storageKey - harness-home relative key.
 * @param base64 - payload.
 */
export async function writeSpaceBlob(storageKey: string, base64: string): Promise<void> {
  const path = spaceBlobPath(storageKey)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, Buffer.from(base64, 'base64'))
}

/**
 * Remove a blob file after its reference count reaches zero.
 * @param storageKey - harness-home relative key.
 */
export async function removeSpaceBlob(storageKey: string): Promise<void> {
  await rm(spaceBlobPath(storageKey), { force: true })
}
