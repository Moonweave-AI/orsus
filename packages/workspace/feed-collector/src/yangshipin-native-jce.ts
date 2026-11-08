/** Bounded Tencent JCE values used by the Yangshipin publisher's native gateway. */
import { FeedAccountError } from './account-errors.ts'

/** Decoded JCE struct indexed by its numeric field tags. */
export interface YangshipinJceStruct { readonly [tag: number]: YangshipinJceValue }
/** Native JCE primitives, structs, lists, and maps. */
export type YangshipinJceValue = string | number | bigint | Uint8Array | YangshipinJceStruct
  | readonly YangshipinJceValue[] | ReadonlyMap<YangshipinJceValue, YangshipinJceValue>

function fail(): never { throw new FeedAccountError('protocol') }
function isList(value: YangshipinJceValue): value is readonly YangshipinJceValue[] { return Array.isArray(value) }
function isMap(value: YangshipinJceValue): value is ReadonlyMap<YangshipinJceValue, YangshipinJceValue> { return value instanceof Map }

/** Encode a native JCE struct with UTF-8 text.
 * @param fields - Publisher field tags and values.
 * @returns Encoded struct contents without an outer struct tag.
 */
export function encodeYangshipinJce(fields: YangshipinJceStruct): Buffer {
  const chunks: Buffer[] = []
  const head = (type: number, tag: number) => { chunks.push(tag < 15 ? Buffer.from([tag << 4 | type]) : Buffer.from([240 | type, tag])) }
  const write = (value: YangshipinJceValue, tag: number, depth: number): void => {
    if (depth > 32 || !Number.isSafeInteger(tag) || tag < 0 || tag > 255) fail()
    if (typeof value === 'number' || typeof value === 'bigint') {
      if (typeof value === 'number' && !Number.isSafeInteger(value)) fail()
      const n = BigInt(value)
      if (n === 0n) { head(12, tag); return }
      const size = n >= -128n && n <= 127n ? 1 : n >= -32768n && n <= 32767n ? 2 : n >= -2147483648n && n <= 2147483647n ? 4 : 8
      if (n < -(1n << 63n) || n >= 1n << 63n) fail()
      head({ 1: 0, 2: 1, 4: 2, 8: 3 }[size], tag)
      const bytes = Buffer.alloc(size)
      if (size === 8) bytes.writeBigInt64BE(n)
      else bytes.writeIntBE(Number(n), 0, size)
      chunks.push(bytes); return
    }
    if (typeof value === 'string') {
      const bytes = Buffer.from(value)
      head(bytes.length <= 255 ? 6 : 7, tag)
      const length = Buffer.alloc(bytes.length <= 255 ? 1 : 4)
      if (length.length === 1) length.writeUInt8(bytes.length)
      else length.writeInt32BE(bytes.length)
      chunks.push(length, bytes); return
    }
    if (value instanceof Uint8Array) {
      head(13, tag); head(0, 0); write(value.length, 0, depth + 1); chunks.push(Buffer.from(value)); return
    }
    if (isList(value)) {
      head(9, tag); write(value.length, 0, depth + 1)
      for (const item of value) write(item, 0, depth + 1)
      return
    }
    if (isMap(value)) {
      head(8, tag); write(value.size, 0, depth + 1)
      for (const [key, item] of value) { write(key, 0, depth + 1); write(item, 1, depth + 1) }
      return
    }
    head(10, tag)
    for (const key of Object.keys(value)) {
      const item = value[Number(key)]
      if (item === undefined) fail()
      write(item, Number(key), depth + 1)
    }
    head(11, 0)
  }
  for (const tag of Object.keys(fields)) {
    const value = fields[Number(tag)]
    if (value === undefined) fail()
    write(value, Number(tag), 0)
  }
  return Buffer.concat(chunks)
}

/** Decode bounded native JCE struct contents and reject malformed lengths or duplicate fields.
 * @param input - Native response bytes after the gateway envelope has been validated.
 * @returns Numeric field tags preserving int64 values as bigint.
 */
export function decodeYangshipinJce(input: Uint8Array): YangshipinJceStruct {
  const bytes = Buffer.from(input)
  let offset = 0
  let values = 0
  const take = (size: number): Buffer => {
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > bytes.length) fail()
    const value = bytes.subarray(offset, offset + size); offset += size; return value
  }
  const header = (): { type: number; tag: number } => {
    const byte = take(1)[0] ?? fail()
    return { type: byte & 15, tag: byte >> 4 === 15 ? take(1)[0] ?? fail() : byte >> 4 }
  }
  const count = (depth: number): number => {
    const { type, tag } = header()
    const size = tag === 0 ? read(type, depth) : fail()
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > Math.min(bytes.length, 100_000)) fail()
    return size
  }
  const struct = (depth: number, nested: boolean): YangshipinJceStruct => {
    const result: Record<number, YangshipinJceValue> = {}
    while (offset < bytes.length) {
      const { type, tag } = header()
      if (type === 11) { if (!nested || tag !== 0) fail(); return result }
      if (Object.hasOwn(result, tag)) fail()
      result[tag] = read(type, depth + 1)
    }
    if (nested) fail()
    return result
  }
  const read = (type: number, depth: number): YangshipinJceValue => {
    if (depth > 32 || ++values > 100_000) fail()
    switch (type) {
      case 0: return take(1).readInt8()
      case 1: return take(2).readInt16BE()
      case 2: return take(4).readInt32BE()
      case 3: return take(8).readBigInt64BE()
      case 4: { const n = take(4).readFloatBE(); if (!Number.isFinite(n)) fail(); return n }
      case 5: { const n = take(8).readDoubleBE(); if (!Number.isFinite(n)) fail(); return n }
      case 6: return new TextDecoder('utf-8', { fatal: true }).decode(take(take(1).readUInt8()))
      case 7: return new TextDecoder('utf-8', { fatal: true }).decode(take(take(4).readInt32BE()))
      case 8: {
        const size = count(depth + 1), result = new Map<YangshipinJceValue, YangshipinJceValue>()
        for (let i = 0; i < size; i++) {
          const k = header(), key = read(k.type, depth + 1), v = header()
          if (k.tag !== 0 || v.tag !== 1 || result.has(key)) fail()
          result.set(key, read(v.type, depth + 1))
        }
        return result
      }
      case 9: {
        const size = count(depth + 1), result: YangshipinJceValue[] = []
        for (let i = 0; i < size; i++) { const h = header(); if (h.tag !== 0) fail(); result.push(read(h.type, depth + 1)) }
        return result
      }
      case 10: return struct(depth, true)
      case 12: return 0
      case 13: { const h = header(); if (h.type !== 0 || h.tag !== 0) fail(); return Uint8Array.from(take(count(depth + 1))) }
      default: return fail()
    }
  }
  try { return struct(0, false) } catch (error) { void error; return fail() }
}

/** Require one decoded native struct.
 * @param value - Wire value.
 * @returns Numeric-tag struct or a protocol failure.
 */
export function yangshipinJceStruct(value: YangshipinJceValue | undefined): YangshipinJceStruct {
  if (!value || typeof value !== 'object' || value instanceof Uint8Array || value instanceof Map || Array.isArray(value)) fail()
  return value as YangshipinJceStruct
}
