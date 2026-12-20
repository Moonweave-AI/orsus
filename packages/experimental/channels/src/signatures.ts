/**
 * Platform signature and decryption primitives of the webhook adapters, built on `node:crypto`: SHA-1 and HMAC-SHA256
 * digests, ed25519 verification with raw keys, the QQ bot key derivation, and WeCom callback decryption. Every
 * function takes key material as an argument and keeps none.
 * @module @moonweaveai/orsus-experimental-channels/signatures
 */

import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto'

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
const ED25519_KEY_BYTES = 32
const HEX_SIGNATURE = /^[0-9a-fA-F]{128}$/
const HEX_PUBLIC_KEY = /^[0-9a-fA-F]{64}$/

/** WeCom pads callback plaintext to a multiple of 32 bytes. */
const WECOM_BLOCK_BYTES = 32
const WECOM_AES_KEY = /^[A-Za-z0-9+/]{43}$/

/**
 * Hex SHA-1 of a text.
 * @param text - input.
 * @returns lowercase hex digest.
 */
export function sha1Hex(text: string): string {
  return createHash('sha1').update(text).digest('hex')
}

/**
 * Hex HMAC-SHA256 of a text.
 * @param secret - signing secret.
 * @param text - signed text.
 * @returns lowercase hex digest.
 */
export function hmacSha256Hex(secret: string, text: string): string {
  return createHmac('sha256', secret).update(text).digest('hex')
}

/**
 * Build an ed25519 public key from its raw 32-byte hex form.
 * @param hex - 64 hex characters.
 * @returns the key, or `undefined` when the text is not a 32-byte hex key.
 */
export function ed25519PublicKeyFromHex(hex: string): KeyObject | undefined {
  if (!HEX_PUBLIC_KEY.test(hex)) return undefined
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' })
}

/**
 * Verify an ed25519 signature over a text.
 * @param publicKey - verifying key.
 * @param message - the signed text, in UTF-8.
 * @param signatureHex - 128 hex characters.
 * @returns whether the signature is valid; a malformed signature is simply invalid.
 */
export function verifyEd25519(publicKey: KeyObject, message: string, signatureHex: string): boolean {
  if (!HEX_SIGNATURE.test(signatureHex)) return false
  return verify(null, Buffer.from(message), publicKey, Buffer.from(signatureHex, 'hex'))
}

/** An ed25519 key pair. */
export interface Ed25519KeyPair {
  /** Signing key. */
  readonly privateKey: KeyObject
  /** Verifying key. */
  readonly publicKey: KeyObject
}

/**
 * Derive the QQ bot key pair: the bot secret repeated to 32 bytes is the ed25519 seed.
 * @param secret - bot secret of the QQ open platform.
 * @returns the pair that signs the validation answer and verifies event requests.
 */
export function qqKeyPairFromSecret(secret: string): Ed25519KeyPair {
  const bytes = Buffer.from(secret, 'utf8')
  const seed = Buffer.alloc(ED25519_KEY_BYTES)
  for (let index = 0; index < ED25519_KEY_BYTES; index++) seed[index] = bytes[index % bytes.length] as number
  const privateKey = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' })
  return { privateKey, publicKey: createPublicKey(privateKey) }
}

/**
 * Sign a text with an ed25519 key.
 * @param privateKey - signing key.
 * @param message - text to sign, in UTF-8.
 * @returns the signature as 128 lowercase hex characters.
 */
export function signEd25519Hex(privateKey: KeyObject, message: string): string {
  return sign(null, Buffer.from(message), privateKey).toString('hex')
}

/** Decrypted WeCom callback payload. */
export interface WecomPlaintext {
  /** The XML message the platform sent. */
  readonly message: string
  /** Receive id the platform put after the message: the corp id for an app callback. */
  readonly receiveId: string
}

/**
 * Decode a WeCom EncodingAESKey.
 * @param encodingAesKey - 43 base64 characters from the app callback settings.
 * @returns the 32-byte AES key, or `undefined` when the text is not 43 base64 characters.
 */
export function wecomAesKey(encodingAesKey: string): Buffer | undefined {
  if (!WECOM_AES_KEY.test(encodingAesKey)) return undefined
  return Buffer.from(`${encodingAesKey}=`, 'base64')
}

/**
 * Decrypt a WeCom callback ciphertext: AES-256-CBC with the first 16 key bytes as IV, PKCS#7 padding to 32-byte
 * blocks, and the layout `random(16) | length(4, big endian) | message | receiveId`.
 * @param aesKey - key from {@link wecomAesKey}.
 * @param encrypted - base64 ciphertext.
 * @returns the message and receive id, or `undefined` when the ciphertext, padding, or length field is invalid.
 */
export function decryptWecom(aesKey: Buffer, encrypted: string): WecomPlaintext | undefined {
  const cipher = Buffer.from(encrypted, 'base64')
  if (cipher.byteLength === 0 || cipher.byteLength % 16 !== 0) return undefined
  const decipher = createDecipheriv('aes-256-cbc', aesKey, aesKey.subarray(0, 16))
  decipher.setAutoPadding(false)
  const padded = Buffer.concat([decipher.update(cipher), decipher.final()])
  const pad = padded[padded.byteLength - 1] as number
  if (pad < 1 || pad > WECOM_BLOCK_BYTES || pad > padded.byteLength) return undefined
  for (let index = padded.byteLength - pad; index < padded.byteLength; index++) {
    if (padded[index] !== pad) return undefined
  }
  const plain = padded.subarray(0, padded.byteLength - pad)
  if (plain.byteLength < 20) return undefined
  const length = plain.readUInt32BE(16)
  if (20 + length > plain.byteLength) return undefined
  return {
    message: plain.subarray(20, 20 + length).toString('utf8'),
    receiveId: plain.subarray(20 + length).toString('utf8'),
  }
}

/**
 * Encrypt a WeChat or WeCom callback XML payload using AES-256-CBC with the first 16 key bytes as IV, PKCS#7 padding
 * to 32-byte blocks, and the layout `random(16) | length(4, big endian) | message | receiveId`.
 * @param aesKey - 32-byte key from {@link wecomAesKey}.
 * @param message - UTF-8 XML payload to encrypt.
 * @param receiveId - trailing corp id (WeCom/Kf) or app id (Official Account).
 * @param randomPrefix - optional 16-byte random prefix for deterministic tests.
 * @returns base64 ciphertext.
 */
export function encryptWecom(aesKey: Buffer, message: string, receiveId: string, randomPrefix?: Buffer): string {
  const prefix = randomPrefix ?? randomBytes(16)
  if (prefix.byteLength !== 16) {
    throw new RangeError('encryptWecom randomPrefix must be exactly 16 bytes')
  }
  const body = Buffer.from(message, 'utf8')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.byteLength, 0)
  const plain = Buffer.concat([prefix, length, body, Buffer.from(receiveId, 'utf8')])
  const pad = WECOM_BLOCK_BYTES - (plain.byteLength % WECOM_BLOCK_BYTES)
  const cipher = createCipheriv('aes-256-cbc', aesKey, aesKey.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(pad, pad)])), cipher.final()]).toString('base64')
}
