/**
 * SQLCipher4 page codec used by WeChat 4.x local databases.
 * Port of the MIT `memory/decrypt_sync.py` algorithm from wechat-digest
 * (page size 4096, 80-byte reserve, HMAC-SHA512, AES-CBC).
 * This module decrypts authorized snapshots. It does not read process memory.
 */

import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync, timingSafeEqual } from 'node:crypto'
import { MessageError } from './errors.ts'

export const PAGE_SIZE = 4096
export const RESERVE = 80
const KDF_ITERATIONS = 256_000
const SQLITE_HEADER = Buffer.from('SQLite format 3\u0000', 'latin1')

/** A decrypted database and how much of its WAL was accepted. */
export interface DecryptedSnapshot {
  readonly pages: number
  readonly walFramesApplied: number
  readonly bytes: Buffer
}

/**
 * Derive the 32-byte page key from a passphrase and the database salt.
 * @param passphrase - the captured passphrase, not an already-derived key.
 * @param salt - the 16-byte salt from page 1.
 * @returns the SQLCipher enc key.
 */
export function deriveEncKey(passphrase: Buffer, salt: Buffer): Buffer {
  if (salt.length !== 16) throw new Error('salt must be 16 bytes')
  return pbkdf2Sync(passphrase, salt, KDF_ITERATIONS, 32, 'sha512')
}

function pageKeys(encKey: Buffer, salt: Buffer): { enc: Buffer; mac: Buffer } {
  if (encKey.length !== 32) throw new MessageError('key_mismatch', 'The database key must be 32 bytes.')
  const macSalt = Buffer.from(salt.map(byte => byte ^ 0x3a))
  return { enc: encKey, mac: pbkdf2Sync(encKey, macSalt, 2, 32, 'sha512') }
}

function decryptPage(page: Buffer, number: number, enc: Buffer, mac: Buffer): Buffer {
  if (page.length !== PAGE_SIZE) throw new Error('short encrypted page')
  const reserve = page.subarray(page.length - RESERVE)
  const ciphertext = number === 1 ? page.subarray(16, page.length - RESERVE) : page.subarray(0, page.length - RESERVE)
  const iv = reserve.subarray(0, 16)
  const tag = reserve.subarray(16)
  const pageNumber = Buffer.alloc(4)
  pageNumber.writeUInt32LE(number)
  const expected = createHmac('sha512', mac).update(ciphertext).update(iv).update(pageNumber).digest()
  if (expected.length !== tag.length || !timingSafeEqual(expected, tag)) {
    throw new Error(`SQLCipher page ${String(number)} authentication failed`)
  }
  const decipher = createDecipheriv('aes-256-cbc', enc, iv)
  decipher.setAutoPadding(false)
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  const body = number === 1 ? Buffer.concat([SQLITE_HEADER, plain]) : plain
  return Buffer.concat([body, Buffer.alloc(RESERVE)])
}

function encryptPage(page: Buffer, number: number, enc: Buffer, mac: Buffer, salt: Buffer): Buffer {
  const body = number === 1 ? page.subarray(16, page.length - RESERVE) : page.subarray(0, page.length - RESERVE)
  if (body.length % 16 !== 0) throw new Error('plain page must reserve 80 bytes')
  const hash = createHash('sha256').update(salt).update(uint32le(number)).digest().subarray(0, 16)
  const cipher = createCipheriv('aes-256-cbc', enc, hash)
  cipher.setAutoPadding(false)
  const ciphertext = Buffer.concat([cipher.update(body), cipher.final()])
  const tag = createHmac('sha512', mac).update(ciphertext).update(hash).update(uint32le(number)).digest()
  const output = number === 1
    ? Buffer.concat([salt, ciphertext, hash, tag])
    : Buffer.concat([ciphertext, hash, tag])
  if (output.length !== PAGE_SIZE) throw new Error('encrypted page must be 4096 bytes')
  return output
}

function uint32le(value: number): Buffer {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32LE(value)
  return buffer
}

/**
 * Encrypt a plaintext database whose pages already reserve 80 bytes.
 * @param plain - complete 4096-byte pages beginning with the SQLite header.
 * @param passphrase - fixture or captured passphrase.
 * @param salt - 16-byte salt written into page 1.
 * @returns the ciphertext.
 */
export function encryptSqlite(plain: Buffer, passphrase: Buffer, salt: Buffer): Buffer {
  if (salt.length !== 16) throw new Error('salt must be 16 bytes')
  if (!plain.subarray(0, 16).equals(SQLITE_HEADER) || plain.length % PAGE_SIZE !== 0) {
    throw new Error('fixture input must be a complete SQLite database with 4096-byte pages')
  }
  const encKey = deriveEncKey(passphrase, salt)
  const { enc, mac } = pageKeys(encKey, salt)
  const pages: Buffer[] = []
  for (let offset = 0, number = 1; offset < plain.length; offset += PAGE_SIZE, number += 1) {
    pages.push(encryptPage(plain.subarray(offset, offset + PAGE_SIZE), number, enc, mac, salt))
  }
  return Buffer.concat(pages)
}

/**
 * Authenticate and decrypt a SQLCipher4 snapshot.
 * A partial trailing page is rejected. Page HMAC failures are key mismatches.
 * @param encrypted - the ciphertext, including the leading salt.
 * @param encKey - the 32-byte derived key, not the passphrase.
 * @returns plaintext pages.
 */
export function decryptSqlite(encrypted: Buffer, encKey: Buffer): Buffer {
  if (encrypted.length < 16) throw new MessageError('decode_failed', 'The encrypted database is too short.')
  const salt = encrypted.subarray(0, 16)
  const { enc, mac } = pageKeys(encKey, salt)
  if (encrypted.length % PAGE_SIZE !== 0) throw new MessageError('decode_failed', 'The encrypted database has a partial page.')
  const pages: Buffer[] = []
  for (let offset = 0, number = 1; offset < encrypted.length; offset += PAGE_SIZE, number += 1) {
    const page = encrypted.subarray(offset, offset + PAGE_SIZE)
    try {
      pages.push(decryptPage(Buffer.from(page), number, enc, mac))
    } catch (error) {
      if (error instanceof Error && error.message.includes('authentication failed')) {
        throw new MessageError('key_mismatch', `Page ${String(number)} did not match the supplied key.`)
      }
      throw new MessageError('decode_failed', 'The encrypted database could not be decoded.')
    }
  }
  return Buffer.concat(pages)
}

interface WalFrame {
  readonly page: number
  readonly databasePages: number
  readonly payload: Buffer
}

function checksum(block: Buffer, byteOrder: 'be' | 'le', state: [number, number] = [0, 0]): [number, number] {
  let [s1, s2] = state
  for (let offset = 0; offset < block.length; offset += 8) {
    const x = byteOrder === 'be' ? block.readUInt32BE(offset) : block.readUInt32LE(offset)
    const y = byteOrder === 'be' ? block.readUInt32BE(offset + 4) : block.readUInt32LE(offset + 4)
    s1 = (s1 + x + s2) >>> 0
    s2 = (s2 + y + s1) >>> 0
  }
  return [s1, s2]
}

/**
 * Apply only fully committed WAL frames onto an already decrypted database.
 * A bad checksum or salt mismatch stops the scan. Frames after the last
 * commit marker are left unused.
 * @param wal - the encrypted WAL bytes.
 * @param database - the decrypted database to patch.
 * @param encKey - the same 32-byte key used for the main database.
 * @param salt - the main database salt.
 * @returns how many pages were replaced, and the accepted commit size.
 */
export function applyCommittedWal(wal: Buffer, database: Buffer, encKey: Buffer, salt: Buffer): {
  pages: number
  acceptedCommitPages: number
} {
  if (wal.length < 32) return { pages: 0, acceptedCommitPages: 0 }
  const magic = wal.readUInt32BE(0)
  const pageSize = wal.readUInt32BE(8)
  if ((magic !== 0x377f0682 && magic !== 0x377f0683) || pageSize !== PAGE_SIZE) {
    throw new MessageError('decode_failed', 'The WAL header is not a supported SQLite WAL.')
  }
  const byteOrder = magic === 0x377f0682 ? 'le' as const : 'be' as const
  const salt1 = wal.readUInt32BE(16)
  const salt2 = wal.readUInt32BE(20)
  let state = checksum(wal.subarray(0, 24), byteOrder)
  if (state[0] !== wal.readUInt32BE(24) || state[1] !== wal.readUInt32BE(28)) {
    throw new MessageError('decode_failed', 'The WAL header checksum does not match.')
  }
  const { enc, mac } = pageKeys(encKey, salt)
  const frames: WalFrame[] = []
  let committed = 0
  let position = 32
  while (position + 24 + PAGE_SIZE <= wal.length) {
    const page = wal.readUInt32BE(position)
    const databasePages = wal.readUInt32BE(position + 4)
    const frameSalt1 = wal.readUInt32BE(position + 8)
    const frameSalt2 = wal.readUInt32BE(position + 12)
    const payload = wal.subarray(position + 24, position + 24 + PAGE_SIZE)
    if (frameSalt1 !== salt1 || frameSalt2 !== salt2 || page === 0) break
    const headerAndPage = Buffer.concat([wal.subarray(position, position + 8), payload])
    state = checksum(headerAndPage, byteOrder, state)
    if (state[0] !== wal.readUInt32BE(position + 16) || state[1] !== wal.readUInt32BE(position + 20)) break
    frames.push({ page, databasePages, payload: Buffer.from(payload) })
    if (databasePages !== 0) committed = frames.length
    position += 24 + PAGE_SIZE
  }
  if (committed === 0) return { pages: 0, acceptedCommitPages: 0 }
  const output = Buffer.from(database)
  const updates = frames.slice(0, committed)
  for (const frame of updates) {
    const plain = decryptPage(frame.payload, frame.page, enc, mac)
    plain.copy(output, (frame.page - 1) * PAGE_SIZE)
  }
  const acceptedCommitPages = updates[updates.length - 1]?.databasePages ?? 0
  return { pages: updates.length, acceptedCommitPages }
}

/**
 * Build a WAL header checksum pair for tests and fixture writers.
 * @param header24 - the first 24 header bytes.
 * @param magic - WAL magic, selecting the checksum endianness.
 * @returns the two checksum words.
 */
export function walHeaderChecksum(header24: Buffer, magic: number): [number, number] {
  const byteOrder = magic === 0x377f0682 ? 'le' as const : 'be' as const
  return checksum(header24, byteOrder)
}

/**
 * Build a frame checksum continuing from a header state.
 * @param previous - checksum before this frame.
 * @param prefix - the 8-byte frame prefix plus the encrypted page.
 * @param magic - WAL magic.
 * @returns the frame checksum.
 */
export function walFrameChecksum(previous: [number, number], prefix: Buffer, magic: number): [number, number] {
  const byteOrder = magic === 0x377f0682 ? 'le' as const : 'be' as const
  return checksum(prefix, byteOrder, previous)
}
