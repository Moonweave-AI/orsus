/**
 * Shared multi-platform messaging normalizers, rich message-type decoders, and signed webhook verifiers covering
 * WeChat (Local DB, WeChat Hook, XML), QQ (OneBot v11 / NapCat / LLOneBot / Lagrange & Official Bot), Feishu / Lark,
 * WeCom (XML & Customer Service), DingTalk, Slack, Discord, Telegram, Microsoft Teams, LINE, WhatsApp, Messenger,
 * Viber, Twilio SMS, Signal, iMessage, and WPS 365.
 * @module @moonweaveai/orsus-experimental-integration-apps/messaging-protocol
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { clip, hmacMatches, secretMatches } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppEvent, LocalText, WebhookDelivery, WebhookSource } from '@moonweaveai/orsus-experimental-integrations/types'
import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'

/** Names of the values that a new message gives to an automation. */
export const messageTriggerFields: Readonly<Record<string, LocalText>> = {
  chat: { en: 'Conversation ID', zh: '会话 ID' },
  text: { en: 'Message text', zh: '消息正文' },
  author: { en: 'Sender', zh: '发送人' },
  messageId: { en: 'Message ID', zh: '消息 ID' },
  messageType: { en: 'Message type', zh: '消息类型' },
}

/** Normalized message item usable across `messages.list`, `events.poll`, and `events.webhook`. */
export interface NormalizedMessage {
  readonly id: string
  readonly chat: string
  readonly chatName?: string
  readonly author: string
  readonly authorName?: string
  readonly text: string
  readonly messageType: string
  readonly at: number
  readonly isoAt: string
  readonly group?: boolean
  readonly fromSelf?: boolean
  readonly replyTo?: string
}

function asObj(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function str(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/**
 * Parse a second, millisecond, or ISO-8601 timestamp into Unix milliseconds.
 * @param raw - raw timestamp value from a platform payload.
 * @returns Unix epoch milliseconds.
 */
export function parseTimestampMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw < 10_000_000_000 ? Math.trunc(raw * 1000) : Math.trunc(raw)
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const trimmed = raw.trim()
    if (/^\d+(?:\.\d+)?$/u.test(trimmed)) {
      const n = Number(trimmed)
      return n < 10_000_000_000 ? Math.trunc(n * 1000) : Math.trunc(n)
    }
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.now()
}

/**
 * Build a `message.received` `AppEvent` carrying chat metadata, message type, and display names for automations and
 * the bidirectional `#/messages` bridge.
 * @param params - normalized inbound message fields.
 * @returns zero or one `AppEvent`.
 */
export function buildInboundEvent(params: {
  readonly id: string
  readonly chat: string
  readonly chatName?: string
  readonly author: string
  readonly authorName?: string
  readonly text: string
  readonly messageType?: string
  readonly at: number
  readonly messageId?: string
  readonly group?: boolean
}): AppEvent[] {
  const cleanChat = params.chat.trim()
  const cleanText = clip(params.text.trim(), 4000)
  const cleanAuthor = params.author.trim() || 'member'
  const msgId = (params.messageId ?? params.id).trim()
  if (cleanChat === '' || cleanText === '' || msgId === '') return []
  const data: Record<string, string | number | boolean | null> = {
    chat: cleanChat,
    text: cleanText,
    author: params.authorName?.trim() || cleanAuthor,
    messageId: msgId,
    messageType: params.messageType ?? 'text',
  }
  if (params.chatName !== undefined && params.chatName.trim() !== '') data['chatName'] = params.chatName.trim()
  if (params.authorName !== undefined && params.authorName.trim() !== '') data['authorName'] = params.authorName.trim()
  if (params.group === true) data['group'] = true
  return [{
    id: params.id.trim() || msgId,
    trigger: 'message.received',
    title: clip(cleanText, 100) || cleanChat,
    subject: cleanChat,
    actor: cleanAuthor,
    at: params.at,
    data,
  }]
}

/**
 * Build a `directory.updated` `AppEvent` when a messaging platform's friend or group list changes.
 * @param digest - content digest of the current group and friend directory.
 * @param groupCount - number of groups observed.
 * @param friendCount - number of friends/contacts observed.
 * @param at - Unix milliseconds timestamp.
 * @returns one `AppEvent`.
 */
export function buildDirectoryUpdatedEvent(
  digest: string,
  groupCount: number,
  friendCount: number,
  at: number = Date.now(),
): AppEvent {
  return {
    id: `directory:${digest}`,
    trigger: 'directory.updated',
    title: `Groups: ${groupCount}, Contacts: ${friendCount}`,
    subject: 'directory',
    at,
    data: { digest, groupCount, friendCount },
  }
}

/**
 * Decode OneBot v11 message content — whether an array of typed segments (`[{ type, data }]`) or a CQ-code string —
 * preserving every message type (text, image, voice/record, video, file, at, reply, face/mface, forward, json/xml card,
 * location, share, music, poke).
 * @param rawMessage - `message` array/string from OneBot v11.
 * @param rawFallback - optional `raw_message` fallback string.
 * @returns readable display text and primary message type.
 */
export function decodeOneBotMessage(
  rawMessage: unknown,
  rawFallback?: string,
): { readonly text: string; readonly messageType: string; readonly replyTo?: string } {
  const parts: string[] = []
  let primaryType = 'text'
  let replyTo: string | undefined
  const recordType = (kind: string): void => {
    if (primaryType === 'text' && kind !== 'text') primaryType = kind
  }

  if (Array.isArray(rawMessage)) {
    for (const seg of rawMessage) {
      const obj = asObj(seg)
      if (obj === undefined) continue
      const type = str(obj['type']).toLowerCase()
      const data = asObj(obj['data']) ?? {}
      switch (type) {
        case 'text': {
          const t = typeof data['text'] === 'string' ? data['text'] : ''
          if (t !== '') parts.push(t)
          break
        }
        case 'at': {
          const qq = str(data['qq'])
          const name = str(data['name'])
          parts.push(qq === 'all' ? '@全体成员' : `@${name || qq}`)
          break
        }
        case 'reply': {
          const rid = str(data['id'])
          if (rid !== '') {
            replyTo = rid
            parts.push(`[引用消息 #${rid}]`)
          }
          break
        }
        case 'image': {
          recordType('image')
          const summary = str(data['summary']) || str(data['file']) || str(data['url'])
          parts.push(summary !== '' ? `[图片: ${summary}]` : '[图片]')
          break
        }
        case 'record': {
          recordType('voice')
          const file = str(data['file']) || str(data['url'])
          parts.push(file !== '' ? `[语音: ${file}]` : '[语音]')
          break
        }
        case 'video': {
          recordType('video')
          const file = str(data['file']) || str(data['url'])
          parts.push(file !== '' ? `[视频: ${file}]` : '[视频]')
          break
        }
        case 'file': {
          recordType('file')
          const name = str(data['name']) || str(data['file'])
          parts.push(name !== '' ? `[文件: ${name}]` : '[文件]')
          break
        }
        case 'face': {
          recordType('emoji')
          parts.push(`[QQ表情:${str(data['id'])}]`)
          break
        }
        case 'mface':
        case 'marketface': {
          recordType('sticker')
          const summary = str(data['summary']) || str(data['emoji_id'])
          parts.push(summary !== '' ? `[商城表情: ${summary}]` : '[商城表情]')
          break
        }
        case 'forward':
        case 'node': {
          recordType('forward')
          const fid = str(data['id'])
          parts.push(fid !== '' ? `[合并转发 #${fid}]` : '[合并转发]')
          break
        }
        case 'json': {
          recordType('card')
          const rawJson = str(data['data'])
          let cardDesc = ''
          if (rawJson.startsWith('{')) {
            try {
              const parsed = asObj(JSON.parse(rawJson))
              const prompt = str(parsed?.['prompt'])
              const meta = asObj(parsed?.['meta'])
              const detail = asObj(meta?.['detail_1']) ?? asObj(meta?.['news'])
              cardDesc = prompt || str(detail?.['desc']) || str(detail?.['title'])
            } catch (parseErr: unknown) {
              // Fall back to generic card label when QQ ark JSON is truncated.
              void parseErr
            }
          }
          parts.push(cardDesc !== '' ? `[卡片: ${cardDesc}]` : '[JSON卡片]')
          break
        }
        case 'xml': {
          recordType('card')
          parts.push('[XML卡片]')
          break
        }
        case 'location': {
          recordType('location')
          const title = str(data['title']) || str(data['content'])
          const lat = str(data['lat'])
          const lon = str(data['lon'])
          parts.push(`[位置: ${title}${lat !== '' && lon !== '' ? ` (${lat},${lon})` : ''}]`)
          break
        }
        case 'share': {
          recordType('link')
          parts.push(`[分享: ${str(data['title']) || str(data['url'])}]`)
          break
        }
        case 'music': {
          recordType('music')
          parts.push(`[音乐: ${str(data['title']) || str(data['id'])}]`)
          break
        }
        case 'poke':
        case 'shake': {
          recordType('pat')
          parts.push('[戳一戳]')
          break
        }
        case 'rps':
        case 'dice': {
          recordType(type)
          parts.push(type === 'rps' ? '[猜拳]' : '[骰子]')
          break
        }
        default: {
          if (type !== '') {
            recordType(type)
            parts.push(`[${type}]`)
          }
          break
        }
      }
    }
  } else {
    const source = typeof rawMessage === 'string' && rawMessage !== '' ? rawMessage : (rawFallback ?? '')
    if (source !== '') {
      const decoded = source.replace(/\[CQ:([a-zA-Z0-9_-]+)(?:,([^\]]*))?\]/gu, (_full, rawKind: string, rawArgs?: string) => {
        const kind = rawKind.toLowerCase()
        const kv = new Map<string, string>()
        if (rawArgs !== undefined) {
          for (const pair of rawArgs.split(',')) {
            const eq = pair.indexOf('=')
            if (eq > 0) kv.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
          }
        }
        if (kind === 'at') {
          const qq = kv.get('qq') ?? ''
          return qq === 'all' ? '@全体成员' : `@${kv.get('name') ?? qq}`
        }
        if (kind === 'reply') {
          const rid = kv.get('id')
          if (rid !== undefined) replyTo = rid
          return `[引用消息 #${rid ?? ''}]`
        }
        if (kind === 'image') { recordType('image'); return `[图片: ${kv.get('summary') ?? kv.get('file') ?? ''}]` }
        if (kind === 'record') { recordType('voice'); return `[语音: ${kv.get('file') ?? ''}]` }
        if (kind === 'video') { recordType('video'); return `[视频: ${kv.get('file') ?? ''}]` }
        if (kind === 'file') { recordType('file'); return `[文件: ${kv.get('name') ?? kv.get('file') ?? ''}]` }
        if (kind === 'face') { recordType('emoji'); return `[QQ表情:${kv.get('id') ?? ''}]` }
        if (kind === 'mface') { recordType('sticker'); return `[商城表情: ${kv.get('summary') ?? ''}]` }
        if (kind === 'forward') { recordType('forward'); return `[合并转发 #${kv.get('id') ?? ''}]` }
        if (kind === 'json') { recordType('card'); return '[JSON卡片]' }
        if (kind === 'poke') { recordType('pat'); return '[戳一戳]' }
        recordType(kind)
        return `[${kind}]`
      })
      parts.push(decoded)
    }
  }

  const text = parts.join(' ').replace(/\s+/gu, ' ').trim()
  return {
    text: text || (rawFallback?.trim() || '[QQ消息]'),
    messageType: primaryType,
    ...(replyTo === undefined ? {} : { replyTo }),
  }
}

/**
 * Decode a WeChat Hook (`shuziyuxingxing-stack/wechat-hook`, `aixed/WeChat-Hook`, Gewechat, WeChatFerry) message record
 * into rich text and message type without dropping images, voice/ASR, files, videos, stickers, quotes, pats, links, or
 * merged forwarded history.
 * @param record - raw JSON message object from WeChat Hook HTTP or webhook delivery.
 * @returns normalized text, message type, and optional quoted reply id.
 */
export function decodeWechatHookMessage(
  record: Readonly<Record<string, unknown>>,
): { readonly text: string; readonly messageType: string; readonly replyTo?: string } {
  const rawType = record['msgType'] ?? record['type'] ?? record['MsgType']
  const typeNum = typeof rawType === 'number' ? rawType : (/^\d+$/u.test(str(rawType)) ? Number(str(rawType)) : undefined)
  const typeStr = typeof rawType === 'string' && !/^\d+$/u.test(rawType) ? rawType.toLowerCase() : ''
  const subType = Number(record['subType'] ?? record['appMsgType'] ?? 0)
  const content = str(record['content'] ?? record['text'] ?? record['msg'] ?? record['Content'])
  const title = str(record['title'] ?? record['fileName'] ?? record['filename'] ?? record['name'])
  const url = str(record['url'] ?? record['link'] ?? record['mediaUrl'] ?? record['filePath'])
  const asr = str(record['asrText'] ?? record['transcript'] ?? record['recognition'])
  const quote = str(record['quoteText'] ?? record['referContent'] ?? record['replyText'])
  const replyTo = str(record['replyMsgId'] ?? record['referMsgId']) || undefined

  if (typeNum === 3 || typeStr === 'image' || typeStr === 'img') {
    const detail = title || url
    return { text: detail !== '' ? `[图片: ${detail}]` : '[图片]', messageType: 'image' }
  }
  if (typeNum === 34 || typeStr === 'voice' || typeStr === 'audio') {
    if (asr !== '') return { text: `[语音] ${asr}`, messageType: 'voice' }
    return { text: content !== '' ? `[语音] ${content}` : '[语音]', messageType: 'voice' }
  }
  if (typeNum === 43 || typeStr === 'video') {
    const detail = title || url
    return { text: detail !== '' ? `[视频: ${detail}]` : '[视频]', messageType: 'video' }
  }
  if (typeNum === 47 || typeStr === 'emoji' || typeStr === 'sticker') {
    const desc = title || content
    return { text: desc !== '' ? `[表情包: ${desc}]` : '[表情包]', messageType: 'sticker' }
  }
  if (typeNum === 48 || typeStr === 'location') {
    const label = str(record['label']) || title || content
    return { text: label !== '' ? `[位置: ${label}]` : '[位置]', messageType: 'location' }
  }
  if (typeNum === 42 || typeNum === 37 || typeStr === 'card') {
    return { text: `[名片: ${title || content || '联系人'}]`, messageType: 'card' }
  }
  if (typeNum === 10000 || typeNum === 922746929 || typeStr === 'pat' || typeStr === 'sysmsg' || typeStr === 'system') {
    const patText = content || title || '拍了拍'
    return { text: `[拍一拍/系统] ${patText}`, messageType: typeStr === 'pat' || patText.includes('拍了拍') ? 'pat' : 'system' }
  }
  if (typeNum === 49 || typeStr === 'file' || typeStr === 'link' || typeStr === 'article' || typeStr === 'quote' || typeStr === 'forward' || typeStr === 'appmsg') {
    if (subType === 6 || typeStr === 'file') {
      return { text: `[文件: ${title || url || content || '未命名文件'}]`, messageType: 'file' }
    }
    if (subType === 57 || typeStr === 'quote' || quote !== '') {
      const body = content || title
      const prefix = quote !== '' ? `[引用: ${clip(quote, 120)}] ` : '[引用回复] '
      return { text: `${prefix}${body}`.trim(), messageType: 'quote', ...(replyTo === undefined ? {} : { replyTo }) }
    }
    if (subType === 19 || typeStr === 'forward') {
      return { text: `[合并转发: ${title || content || '聊天记录'}]`, messageType: 'forward' }
    }
    if (subType === 33 || subType === 36) {
      return { text: `[小程序: ${title || content || '小程序卡片'}]`, messageType: 'miniprogram' }
    }
    const linkSummary = [title, content, url].filter(item => item !== '').join(' ')
    return { text: `[链接/文章卡片] ${linkSummary || '卡片消息'}`, messageType: 'link' }
  }
  if (typeNum === 50 || typeStr === 'voip') {
    return { text: `[音视频通话] ${content || title}`.trim(), messageType: 'voip' }
  }
  const finalText = quote !== '' ? `[引用: ${clip(quote, 120)}] ${content}` : (content || title || '[微信消息]')
  return {
    text: finalText,
    messageType: typeStr || 'text',
    ...(replyTo === undefined ? {} : { replyTo }),
  }
}

/**
 * Decode ALL Feishu / Lark `msg_type` payloads (`text`, `post`, `image`, `file`, `audio`, `media`, `sticker`,
 * `interactive`, `share_chat`, `share_user`, `merge_forward`, `location`, `todo`, `calendar`, `system`).
 * @param msgType - Feishu `msg_type`.
 * @param rawContent - JSON-encoded or plain `content` string.
 * @param mentions - optional Feishu `mentions` array mapping `@_user_N` keys to display names.
 * @returns readable display text and message type.
 */
export function decodeFeishuMessage(
  msgType: string,
  rawContent: string,
  mentions?: readonly { readonly key?: string | undefined; readonly name?: string | undefined }[],
): { readonly text: string; readonly messageType: string } {
  const kind = msgType.trim().toLowerCase() || 'text'
  let parsed: Record<string, unknown> | undefined
  if (rawContent.trim().startsWith('{')) {
    try {
      parsed = asObj(JSON.parse(rawContent))
    } catch (parseErr: unknown) {
      void parseErr
    }
  }
  const replaceMentions = (input: string): string => {
    let out = input
    for (const item of mentions ?? []) {
      if (typeof item.key === 'string' && item.key !== '' && typeof item.name === 'string' && item.name !== '') {
        out = out.replaceAll(item.key, `@${item.name}`)
      }
    }
    return out
  }

  if (kind === 'text') {
    const t = parsed !== undefined && typeof parsed['text'] === 'string' ? parsed['text'] : rawContent
    return { text: replaceMentions(t).trim() || '[文本]', messageType: 'text' }
  }
  if (kind === 'post') {
    const localeBody = asObj(parsed?.['zh_cn']) ?? asObj(parsed?.['en_us']) ?? parsed
    const title = str(localeBody?.['title'])
    const blocks = Array.isArray(localeBody?.['content']) ? localeBody['content'] : []
    const lines: string[] = []
    if (title !== '') lines.push(title)
    for (const row of blocks) {
      if (!Array.isArray(row)) continue
      const rowParts: string[] = []
      for (const nodeRaw of row) {
        const node = asObj(nodeRaw)
        if (node === undefined) continue
        const tag = str(node['tag'])
        if (tag === 'text' || tag === 'code_block') {
          const val = str(node['text'])
          if (val !== '') rowParts.push(val)
        } else if (tag === 'a') {
          const label = str(node['text'])
          const href = str(node['href'])
          rowParts.push(href !== '' && label !== href ? `${label} (${href})` : (label || href))
        } else if (tag === 'at') {
          rowParts.push(`@${str(node['user_name']) || str(node['user_id'])}`)
        } else if (tag === 'img') {
          rowParts.push(`[图片: ${str(node['image_key'])}]`)
        } else if (tag === 'media') {
          rowParts.push(`[视频: ${str(node['file_key'])}]`)
        } else if (tag === 'emotion') {
          rowParts.push(`[表情: ${str(node['emoji_type'])}]`)
        }
      }
      if (rowParts.length > 0) lines.push(rowParts.join(' '))
    }
    return { text: replaceMentions(lines.join('\n')).trim() || '[富文本消息]', messageType: 'post' }
  }
  if (kind === 'image') return { text: `[图片: ${str(parsed?.['image_key']) || 'image'}]`, messageType: 'image' }
  if (kind === 'file') return { text: `[文件: ${str(parsed?.['file_name']) || str(parsed?.['file_key']) || 'file'}]`, messageType: 'file' }
  if (kind === 'audio') {
    const dur = str(parsed?.['duration'])
    return { text: `[语音: ${str(parsed?.['file_key']) || 'audio'}${dur !== '' ? ` ${dur}ms` : ''}]`, messageType: 'voice' }
  }
  if (kind === 'media') return { text: `[视频: ${str(parsed?.['file_name']) || str(parsed?.['file_key']) || 'media'}]`, messageType: 'video' }
  if (kind === 'sticker') return { text: `[表情包: ${str(parsed?.['file_key']) || 'sticker'}]`, messageType: 'sticker' }
  if (kind === 'interactive') {
    const header = asObj(parsed?.['header'])
    const headerTitle = asObj(header?.['title'])
    const title = str(headerTitle?.['content']) || str(parsed?.['title'])
    const elements = Array.isArray(parsed?.['elements']) ? parsed['elements'] : []
    const texts: string[] = []
    if (title !== '') texts.push(title)
    for (const row of elements) {
      const item = asObj(row)
      if (item !== undefined && typeof item['text'] === 'string') texts.push(item['text'])
      else if (Array.isArray(row)) {
        for (const sub of row) {
          const subObj = asObj(sub)
          if (subObj !== undefined && typeof subObj['text'] === 'string') texts.push(subObj['text'])
        }
      }
    }
    return { text: `[卡片] ${texts.join(' ').trim() || '飞书交互卡片'}`, messageType: 'card' }
  }
  if (kind === 'share_chat') return { text: `[群名片: ${str(parsed?.['chat_id'])}]`, messageType: 'share_chat' }
  if (kind === 'share_user') return { text: `[个人名片: ${str(parsed?.['user_id'])}]`, messageType: 'share_user' }
  if (kind === 'merge_forward') return { text: '[合并转发消息]', messageType: 'forward' }
  if (kind === 'location') return { text: `[位置: ${str(parsed?.['name']) || str(parsed?.['latitude'])}]`, messageType: 'location' }
  const summary = str(parsed?.['text']) || str(parsed?.['title']) || str(parsed?.['summary'])
  return { text: summary !== '' ? `[${kind}] ${summary}` : `[${kind}]`, messageType: kind }
}

/**
 * Decode a WeCom Customer Service (`kf/sync_msg`) JSON message covering text, image, voice, video, file, location,
 * link, business_card, miniprogram, merged_msg, and event messages.
 * @param row - one `msg_list` item from WeCom `kf/sync_msg`.
 * @returns readable display text and message type.
 */
export function decodeWecomKfMessage(
  row: Readonly<Record<string, unknown>>,
): { readonly text: string; readonly messageType: string } {
  const msgtype = str(row['msgtype']).toLowerCase() || 'text'
  const textObj = asObj(row['text'])
  if (msgtype === 'text') return { text: str(textObj?.['content']) || '[文本]', messageType: 'text' }
  if (msgtype === 'image') return { text: `[图片: ${str(asObj(row['image'])?.['media_id'])}]`, messageType: 'image' }
  if (msgtype === 'voice') return { text: `[语音: ${str(asObj(row['voice'])?.['media_id'])}]`, messageType: 'voice' }
  if (msgtype === 'video') return { text: `[视频: ${str(asObj(row['video'])?.['media_id'])}]`, messageType: 'video' }
  if (msgtype === 'file') return { text: `[文件: ${str(asObj(row['file'])?.['media_id'])}]`, messageType: 'file' }
  if (msgtype === 'location') {
    const loc = asObj(row['location'])
    return { text: `[位置: ${str(loc?.['name']) || str(loc?.['address'])}]`, messageType: 'location' }
  }
  if (msgtype === 'link') {
    const link = asObj(row['link'])
    return { text: `[链接: ${str(link?.['title'])}] ${str(link?.['url'])}`.trim(), messageType: 'link' }
  }
  if (msgtype === 'miniprogram') {
    const mp = asObj(row['miniprogram'])
    return { text: `[小程序: ${str(mp?.['title'])}]`, messageType: 'miniprogram' }
  }
  if (msgtype === 'merged_msg') {
    const merged = asObj(row['merged_msg'])
    return { text: `[合并转发: ${str(merged?.['title']) || '聊天记录'}]`, messageType: 'forward' }
  }
  if (msgtype === 'event') {
    const ev = asObj(row['event'])
    return { text: `[事件: ${str(ev?.['event_type'])}]`, messageType: 'event' }
  }
  return { text: `[${msgtype}]`, messageType: msgtype }
}

/**
 * Decode a Telegram `Message` object across every Telegram content type (`text`, `caption`, `photo`, `voice`, `audio`,
 * `video`, `video_note`, `document`, `sticker`, `animation`, `location`, `contact`, `poll`).
 * @param msg - Telegram message JSON object.
 * @returns readable display text and detected message type.
 */
export function decodeTelegramMessage(
  msg: Readonly<Record<string, unknown>>,
): { readonly text: string; readonly messageType: string } {
  const parts: string[] = []
  let messageType = 'text'
  const text = str(msg['text'])
  const caption = str(msg['caption'])
  if (text !== '') parts.push(text)
  if (Array.isArray(msg['photo']) && msg['photo'].length > 0) {
    messageType = 'image'
    parts.push('[图片]')
  } else if (asObj(msg['voice']) !== undefined) {
    messageType = 'voice'
    parts.push(`[语音 ${str(asObj(msg['voice'])?.['duration'])}s]`.trim())
  } else if (asObj(msg['audio']) !== undefined) {
    const a = asObj(msg['audio'])
    messageType = 'audio'
    parts.push(`[音频: ${str(a?.['title']) || str(a?.['file_name']) || 'audio'}]`)
  } else if (asObj(msg['video']) !== undefined) {
    const v = asObj(msg['video'])
    messageType = 'video'
    parts.push(`[视频: ${str(v?.['file_name']) || 'video'}]`)
  } else if (asObj(msg['video_note']) !== undefined) {
    messageType = 'video'
    parts.push('[圆视频]')
  } else if (asObj(msg['document']) !== undefined) {
    const d = asObj(msg['document'])
    messageType = 'file'
    parts.push(`[文件: ${str(d?.['file_name']) || 'document'}]`)
  } else if (asObj(msg['sticker']) !== undefined) {
    const s = asObj(msg['sticker'])
    messageType = 'sticker'
    parts.push(`[贴纸: ${str(s?.['emoji']) || str(s?.['set_name']) || 'sticker'}]`)
  } else if (asObj(msg['animation']) !== undefined) {
    messageType = 'animation'
    parts.push('[GIF动图]')
  } else if (asObj(msg['location']) !== undefined) {
    const l = asObj(msg['location'])
    messageType = 'location'
    parts.push(`[位置: ${str(l?.['latitude'])},${str(l?.['longitude'])}]`)
  } else if (asObj(msg['contact']) !== undefined) {
    const c = asObj(msg['contact'])
    messageType = 'contact'
    parts.push(`[联系人名片: ${str(c?.['first_name'])} ${str(c?.['phone_number'])}]`.trim())
  } else if (asObj(msg['poll']) !== undefined) {
    const p = asObj(msg['poll'])
    messageType = 'poll'
    parts.push(`[投票: ${str(p?.['question'])}]`)
  }
  if (caption !== '' && caption !== text) parts.push(caption)
  return { text: parts.join(' ').trim() || '[Telegram消息]', messageType }
}

/**
 * Decode a DingTalk robot/callback message across `text`, `richText`, `picture`, `audio` (with ASR), `video`, `file`,
 * `markdown`, `actionCard`, `link`, and `chatRecord`.
 * @param record - DingTalk inbound JSON payload.
 * @returns readable display text and message type.
 */
export function decodeDingTalkMessage(
  record: Readonly<Record<string, unknown>>,
): { readonly text: string; readonly messageType: string } {
  const msgtype = str(record['msgtype']).toLowerCase() || 'text'
  if (msgtype === 'text') {
    const content = str(asObj(record['text'])?.['content']) || str(record['content'])
    return { text: content || '[文本]', messageType: 'text' }
  }
  if (msgtype === 'richtext') {
    const richVal = asObj(record['content'])?.['richText']
    const rich: readonly unknown[] = Array.isArray(richVal) ? richVal : []
    const parts = rich.map((node) => {
      const obj = asObj(node)
      if (obj === undefined) return ''
      if (typeof obj['text'] === 'string') return obj['text']
      if (typeof obj['downloadCode'] === 'string' || obj['type'] === 'picture') return '[图片]'
      return ''
    }).filter(item => item !== '')
    return { text: parts.join(' ').trim() || '[富文本]', messageType: 'richText' }
  }
  if (msgtype === 'picture' || msgtype === 'image') return { text: '[图片]', messageType: 'image' }
  if (msgtype === 'audio' || msgtype === 'voice') {
    const recognition = str(asObj(record['content'])?.['recognition']) || str(record['recognition'])
    return { text: recognition !== '' ? `[语音] ${recognition}` : '[语音]', messageType: 'voice' }
  }
  if (msgtype === 'video') return { text: '[视频]', messageType: 'video' }
  if (msgtype === 'file') {
    const name = str(asObj(record['content'])?.['fileName']) || str(record['fileName'])
    return { text: `[文件: ${name || 'file'}]`, messageType: 'file' }
  }
  if (msgtype === 'markdown') {
    const md = asObj(record['markdown'])
    return { text: `${str(md?.['title'])} ${str(md?.['text'])}`.trim() || '[Markdown]', messageType: 'markdown' }
  }
  if (msgtype === 'chatrecord') return { text: '[合并转发聊天记录]', messageType: 'forward' }
  return { text: `[${msgtype}]`, messageType: msgtype }
}

/**
 * Decode a Slack message with text, uploaded files, attachments, and blocks.
 * @param row - Slack message object from `conversations.history` or Events API.
 * @returns readable display text and detected message type.
 */
export function decodeSlackMessage(
  row: Readonly<Record<string, unknown>>,
): { readonly text: string; readonly messageType: string } {
  const parts: string[] = []
  let messageType = 'text'
  const text = str(row['text'])
  if (text !== '') parts.push(text)
  const files = Array.isArray(row['files']) ? row['files'] : []
  for (const rawFile of files) {
    const f = asObj(rawFile)
    if (f === undefined) continue
    const mime = str(f['mimetype'])
    const label = mime.startsWith('image/') ? '图片'
      : mime.startsWith('audio/') ? '语音'
        : mime.startsWith('video/') ? '视频'
          : '文件'
    if (messageType === 'text') messageType = mime.startsWith('image/') ? 'image' : 'file'
    const name = str(f['name']) || str(f['title'])
    parts.push(`[${label}${name !== '' ? `: ${name}` : ''}]`)
  }
  const attachments = Array.isArray(row['attachments']) ? row['attachments'] : []
  for (const rawAtt of attachments) {
    const att = asObj(rawAtt)
    if (att === undefined) continue
    const summary = str(att['title']) || str(att['fallback']) || str(att['text'])
    if (summary !== '') {
      if (messageType === 'text') messageType = 'card'
      parts.push(`[附件: ${clip(summary, 200)}]`)
    }
  }
  return { text: parts.join(' ').trim() || '[Slack消息]', messageType }
}

/**
 * Decode a Discord message across `content`, `attachments`, `embeds`, `sticker_items`, and forwarded `message_snapshots`.
 * @param row - Discord message JSON object.
 * @returns readable display text and detected message type.
 */
export function decodeDiscordMessage(
  row: Readonly<Record<string, unknown>>,
): { readonly text: string; readonly messageType: string } {
  const parts: string[] = []
  let messageType = 'text'
  const content = str(row['content'])
  if (content !== '') parts.push(content)
  const attachments = Array.isArray(row['attachments']) ? row['attachments'] : []
  for (const rawAtt of attachments) {
    const att = asObj(rawAtt)
    if (att === undefined) continue
    const ct = str(att['content_type'])
    const label = ct.startsWith('image/') ? '图片'
      : ct.startsWith('audio/') ? '语音'
        : ct.startsWith('video/') ? '视频'
          : '文件'
    if (messageType === 'text') messageType = ct.startsWith('image/') ? 'image' : 'file'
    parts.push(`[${label}: ${str(att['filename']) || str(att['url']) || 'attachment'}]`)
  }
  const embeds = Array.isArray(row['embeds']) ? row['embeds'] : []
  for (const rawEmb of embeds) {
    const emb = asObj(rawEmb)
    if (emb === undefined) continue
    const summary = [str(emb['title']), str(emb['description'])].filter(item => item !== '').join(' - ')
    if (summary !== '') {
      if (messageType === 'text') messageType = 'card'
      parts.push(`[卡片: ${clip(summary, 200)}]`)
    }
  }
  const stickers = Array.isArray(row['sticker_items']) ? row['sticker_items'] : []
  for (const rawSticker of stickers) {
    const st = asObj(rawSticker)
    if (st === undefined) continue
    if (messageType === 'text') messageType = 'sticker'
    parts.push(`[贴纸: ${str(st['name']) || str(st['id'])}]`)
  }
  const snapshots = Array.isArray(row['message_snapshots']) ? row['message_snapshots'] : []
  for (const rawSnap of snapshots) {
    const snapMsg = asObj(asObj(rawSnap)?.['message'])
    if (snapMsg !== undefined) {
      if (messageType === 'text') messageType = 'forward'
      const inner = str(snapMsg['content'])
      parts.push(inner !== '' ? `[转发: ${clip(inner, 200)}]` : '[转发消息]')
    }
  }
  return { text: parts.join(' ').trim() || '[Discord消息]', messageType }
}

/**
 * Decode a Microsoft Teams Graph message across plain/HTML text, attachments, and adaptive cards.
 * @param row - Teams chatMessage JSON object.
 * @returns readable display text and detected message type.
 */
export function decodeTeamsMessage(
  row: Readonly<Record<string, unknown>>,
): { readonly text: string; readonly messageType: string } {
  const parts: string[] = []
  let messageType = 'text'
  const bodyObj = asObj(row['body'])
  const rawBody = str(bodyObj?.['content'])
  if (rawBody !== '') {
    const cleaned = str(bodyObj?.['contentType']).toLowerCase() === 'html'
      ? rawBody.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim()
      : rawBody
    if (cleaned !== '') parts.push(cleaned)
  }
  const attachments = Array.isArray(row['attachments']) ? row['attachments'] : []
  for (const rawAtt of attachments) {
    const att = asObj(rawAtt)
    if (att === undefined) continue
    if (messageType === 'text') messageType = 'file'
    parts.push(`[附件: ${str(att['name']) || str(att['contentType']) || 'attachment'}]`)
  }
  return { text: parts.join(' ').trim() || '[Teams消息]', messageType }
}

/**
 * Verify a chat webhook delivery across Orsus HMAC-SHA256, Slack v0 HMAC-SHA256, OneBot v11 HMAC-SHA1 (`x-signature`),
 * Feishu SHA-256 (`x-lark-signature`), Telegram secret token (`x-telegram-bot-api-secret-token`), and Bearer token.
 * @param delivery - inbound HTTP webhook delivery.
 * @param secret - connection webhook secret.
 * @returns true when the delivery carries a valid signature or secret token.
 */
export function verifyChatDelivery(delivery: WebhookDelivery, secret: string): boolean {
  const sig = delivery.headers['x-orsus-signature']
    ?? delivery.headers['x-hub-signature-256']
    ?? delivery.headers['x-lark-signature']
    ?? delivery.headers['x-qq-signature']
    ?? delivery.headers['x-wechat-signature']
    ?? delivery.headers['x-line-signature']
    ?? delivery.headers['x-viber-content-signature']
    ?? delivery.headers['x-dd-signature']
  if (sig !== undefined && hmacMatches(delivery.body, secret, sig)) return true

  // OneBot v11 (NapCat / LLOneBot / Lagrange) HMAC-SHA1: `x-signature: sha1=<40-hex>`
  const onebotSig = delivery.headers['x-signature']
  if (onebotSig !== undefined) {
    if (onebotSig.startsWith('sha1=')) {
      const hex = onebotSig.slice(5)
      if (/^[0-9a-f]{40}$/iu.test(hex)) {
        const mac = createHmac('sha1', secret).update(delivery.body).digest()
        if (timingSafeEqual(mac, Buffer.from(hex, 'hex'))) return true
      }
    } else if (hmacMatches(delivery.body, secret, onebotSig)) {
      return true
    }
  }

  // Slack Events API: `v0=<hmac-sha256(secret, "v0:<ts>:<body>")>`
  const slackSig = delivery.headers['x-slack-signature']
  const slackTs = delivery.headers['x-slack-request-timestamp']
  if (slackSig?.startsWith('v0=') && slackTs !== undefined && /^\d{9,12}$/u.test(slackTs)) {
    const hex = slackSig.slice(3)
    if (/^[0-9a-f]{64}$/iu.test(hex)) {
      const mac = createHmac('sha256', secret).update(`v0:${slackTs}:`).update(delivery.body).digest()
      if (timingSafeEqual(mac, Buffer.from(hex, 'hex'))) return true
    }
  }

  // Feishu Events v2: `x-lark-signature = sha256(timestamp + nonce + secret + body)`
  const larkSig = delivery.headers['x-lark-signature']
  const larkTs = delivery.headers['x-lark-request-timestamp']
  const larkNonce = delivery.headers['x-lark-request-nonce']
  if (larkSig !== undefined && larkTs !== undefined && larkNonce !== undefined && /^[0-9a-f]{64}$/iu.test(larkSig)) {
    const digest = createHash('sha256').update(larkTs).update(larkNonce).update(secret).update(delivery.body).digest()
    if (timingSafeEqual(digest, Buffer.from(larkSig, 'hex'))) return true
  }

  // LINE Messaging API: `x-line-signature: <base64 hmac-sha256>`
  const lineSig = delivery.headers['x-line-signature']
  if (lineSig !== undefined && lineSig.length >= 16) {
    const expected = createHmac('sha256', secret).update(delivery.body).digest('base64')
    if (secretMatches(expected, lineSig)) return true
  }

  // Telegram Bot API secret header or Bearer token (used by OneBot / BlueBubbles / self-hosted bridges)
  const tgToken = delivery.headers['x-telegram-bot-api-secret-token']
  if (tgToken !== undefined && secretMatches(secret, tgToken)) return true
  const auth = delivery.headers['authorization']
  if (auth?.startsWith('Bearer ') && secretMatches(secret, auth.slice(7).trim())) return true

  return false
}

function parseXmlDelivery(raw: string): AppEvent[] {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(raw)) {
    throw new IntegrationError('Rejected XML DTD in chat webhook', 'INTEGRATION_BAD_ANSWER')
  }
  const parsed: unknown = new XMLParser({ ignoreAttributes: true, parseTagValue: false, processEntities: false }).parse(raw)
  const xml = z.object({
    xml: z.object({
      FromUserName: z.string().min(1),
      ToUserName: z.string().optional(),
      MsgType: z.string().optional(),
      Content: z.string().optional(),
      PicUrl: z.string().optional(),
      MediaId: z.string().optional(),
      Recognition: z.string().optional(),
      Title: z.string().optional(),
      Description: z.string().optional(),
      Url: z.string().optional(),
      Label: z.string().optional(),
      Location_X: z.string().optional(),
      Location_Y: z.string().optional(),
      FileKey: z.string().optional(),
      Event: z.string().optional(),
      EventKey: z.string().optional(),
      ChangeType: z.string().optional(),
      MsgId: z.string().optional(),
      CreateTime: z.string().optional(),
    }),
  }).parse(parsed).xml

  const kind = (xml.MsgType ?? 'text').toLowerCase()
  let text = ''
  if (kind === 'text') {
    text = xml.Content ?? ''
  } else if (kind === 'image') {
    text = `[图片${xml.PicUrl ? `: ${xml.PicUrl}` : xml.MediaId ? `: ${xml.MediaId}` : ''}]`
  } else if (kind === 'voice') {
    text = xml.Recognition ? `[语音] ${xml.Recognition}` : `[语音${xml.MediaId ? `: ${xml.MediaId}` : ''}]`
  } else if (kind === 'video' || kind === 'shortvideo') {
    text = `[视频${xml.MediaId ? `: ${xml.MediaId}` : ''}]`
  } else if (kind === 'file') {
    text = `[文件: ${xml.Title ?? xml.FileKey ?? xml.MediaId ?? 'file'}]`
  } else if (kind === 'location') {
    const coords = xml.Location_X && xml.Location_Y ? ` (${xml.Location_X},${xml.Location_Y})` : ''
    text = `[位置: ${xml.Label ?? ''}${coords}]`.trim()
  } else if (kind === 'link') {
    text = `[链接: ${xml.Title ?? ''}] ${xml.Description ?? ''} ${xml.Url ?? ''}`.trim()
  } else if (kind === 'emotion') {
    text = `[表情${xml.MediaId ? `: ${xml.MediaId}` : ''}]`
  } else if (kind === 'event') {
    text = `[事件: ${xml.Event ?? 'event'}${xml.ChangeType ? `/${xml.ChangeType}` : ''}${xml.EventKey ? ` ${xml.EventKey}` : ''}]`
  } else {
    text = xml.Content ?? `[${kind}]`
  }

  const msgId = xml.MsgId ?? `${xml.FromUserName}-${xml.CreateTime ?? Date.now()}`
  return buildInboundEvent({
    id: msgId,
    chat: xml.FromUserName,
    author: xml.FromUserName,
    text,
    messageType: kind,
    at: parseTimestampMs(xml.CreateTime),
    messageId: msgId,
  })
}

/**
 * Build a multi-platform {@link WebhookSource} that verifies platform signatures and decodes every message type for
 * WeChat (Hook & XML), QQ (OneBot v11 & Official Bot), Feishu, WeCom, DingTalk, Slack, Discord, Telegram, LINE,
 * WhatsApp, Messenger, Viber, Twilio SMS, BlueBubbles iMessage, Signal, and direct JSON envelopes.
 * @param name - human-readable product name.
 * @param customSetup - optional bilingual setup guidance override.
 * @returns webhook source ready for `EventSource.webhook`.
 */
export function readChatWebhook(name: string, customSetup?: { readonly en: string; readonly zh: string }): WebhookSource {
  return {
    setup: customSetup ?? {
      en: `Configure your ${name} callback URL and sign webhook deliveries with HMAC-SHA256 (x-orsus-signature or platform signature header) or Bearer secret.`,
      zh: `在 ${name} 回调设置中填写推送地址，并使用连接密钥进行 HMAC-SHA256 签名（x-orsus-signature 或平台原生签名头）或 Bearer 密钥认证。`,
    },
    verify: verifyChatDelivery,
    read(delivery) {
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(delivery.body).trim()
      if (raw === '') throw new IntegrationError('Empty chat webhook payload', 'INTEGRATION_BAD_ANSWER')
      if (raw.startsWith('<')) return parseXmlDelivery(raw)

      // Twilio SMS form-urlencoded inbound webhook (`MessageSid=...&From=...&Body=...`)
      const contentType = delivery.headers['content-type'] ?? ''
      if (contentType.includes('application/x-www-form-urlencoded') && !raw.startsWith('{')) {
        const params = new URLSearchParams(raw)
        const from = params.get('From') ?? ''
        const body = params.get('Body') ?? ''
        const numMedia = Number(params.get('NumMedia') ?? '0')
        const sid = params.get('MessageSid') ?? `${from}-${Date.now()}`
        const mediaTag = numMedia > 0 ? ` [附件×${numMedia}]` : ''
        return buildInboundEvent({
          id: sid,
          chat: from,
          author: from,
          text: `${body}${mediaTag}`.trim(),
          messageType: numMedia > 0 ? 'media' : 'text',
          at: Date.now(),
          messageId: sid,
        })
      }

      let payload: unknown
      try {
        payload = JSON.parse(raw)
      } catch (error: unknown) {
        throw new IntegrationError('Malformed JSON in chat webhook', 'INTEGRATION_BAD_ANSWER', { cause: error })
      }
      const record = asObj(payload)
      if (record === undefined) {
        throw new IntegrationError('Expected JSON object in chat webhook', 'INTEGRATION_BAD_ANSWER')
      }

      // 1. Slack Events API (`event_callback`)
      if (record['type'] === 'url_verification') return []
      if (record['type'] === 'event_callback') {
        const ev = asObj(record['event'])
        if (ev === undefined || ev['type'] !== 'message') return []
        const subtype = typeof ev['subtype'] === 'string' ? ev['subtype'] : ''
        if (subtype === 'message_deleted' || subtype === 'message_changed') return []
        const ts = str(ev['ts']) || String(Date.now() / 1000)
        const decoded = decodeSlackMessage(ev)
        return buildInboundEvent({
          id: str(record['event_id']) || ts,
          chat: str(ev['channel']),
          author: str(ev['user']) || str(ev['bot_id']) || 'slack-user',
          text: decoded.text,
          messageType: decoded.messageType,
          at: parseTimestampMs(ts),
          messageId: ts,
        })
      }

      // 2. Feishu / Lark Events v2 (`im.message.receive_v1`)
      const fsHeader = asObj(record['header'])
      const fsEvent = asObj(record['event'])
      if (fsHeader !== undefined && fsEvent !== undefined) {
        if (fsHeader['event_type'] !== 'im.message.receive_v1') return []
        const msg = asObj(fsEvent['message']) ?? {}
        const sender = asObj(fsEvent['sender']) ?? {}
        const senderId = asObj(sender['sender_id']) ?? {}
        const mentions = Array.isArray(msg['mentions'])
          ? msg['mentions'].flatMap((item) => {
            const m = asObj(item)
            return m === undefined ? [] : [{ key: str(m['key']), name: str(m['name']) }]
          })
          : undefined
        const msgType = str(msg['message_type']) || str(msg['msg_type']) || 'text'
        const decoded = decodeFeishuMessage(msgType, str(msg['content']), mentions)
        const msgId = str(msg['message_id'])
        return buildInboundEvent({
          id: str(fsHeader['event_id']) || msgId,
          chat: str(msg['chat_id']),
          author: str(senderId['open_id']) || str(senderId['user_id']) || 'feishu-user',
          text: decoded.text,
          messageType: decoded.messageType,
          at: parseTimestampMs(msg['create_time']),
          messageId: msgId,
          group: msg['chat_type'] === 'group',
        })
      }

      // 3. OneBot v11 (NapCat / LLOneBot / Lagrange): `post_type: 'message' | 'message_sent' | 'notice'`
      const postType = str(record['post_type'])
      if (postType === 'meta_event') return []
      if (postType === 'message' || postType === 'message_sent') {
        const isGroup = record['message_type'] === 'group' || record['group_id'] !== undefined
        const groupId = str(record['group_id'])
        const userId = str(record['user_id'])
        const senderObj = asObj(record['sender']) ?? {}
        const authorName = str(senderObj['card']) || str(senderObj['nickname']) || userId || 'qq-user'
        const chat = isGroup ? `group:${groupId}` : `private:${userId}`
        const msgId = str(record['message_id']) || `${chat}-${str(record['time'])}`
        const decoded = decodeOneBotMessage(record['message'], typeof record['raw_message'] === 'string' ? record['raw_message'] : undefined)
        const chatName = str(record['group_name']) || (isGroup ? undefined : authorName)
        return buildInboundEvent({
          id: `onebot:${msgId}`,
          chat,
          ...(chatName === undefined ? {} : { chatName }),
          author: userId || authorName,
          authorName,
          text: decoded.text,
          messageType: decoded.messageType,
          at: parseTimestampMs(record['time']),
          messageId: msgId,
          group: isGroup,
        })
      }
      if (postType === 'notice') {
        const noticeType = str(record['notice_type'])
        const subType = str(record['sub_type'])
        const isGroup = record['group_id'] !== undefined
        const groupId = str(record['group_id'])
        const userId = str(record['user_id']) || str(record['operator_id'])
        const chat = isGroup ? `group:${groupId}` : `private:${userId}`
        let text = ''
        let messageType = 'notice'
        if (noticeType === 'notify' && subType === 'poke') {
          messageType = 'pat'
          text = `[戳一戳] ${userId} 戳了戳 ${str(record['target_id'])}`
        } else if (noticeType === 'group_upload') {
          messageType = 'file'
          const fileObj = asObj(record['file'])
          text = `[群文件上传: ${str(fileObj?.['name']) || 'file'}]`
        } else if (noticeType === 'group_recall' || noticeType === 'friend_recall') {
          messageType = 'recall'
          text = `[消息撤回 #${str(record['message_id'])}]`
        } else {
          return []
        }
        const id = `onebot-notice:${noticeType}:${str(record['time'])}:${userId}`
        return buildInboundEvent({
          id,
          chat,
          author: userId || 'qq-notice',
          text,
          messageType,
          at: parseTimestampMs(record['time']),
          messageId: id,
          group: isGroup,
        })
      }

      // 4. QQ Official Bot webhook (`C2C_MESSAGE_CREATE`, `GROUP_AT_MESSAGE_CREATE`, `AT_MESSAGE_CREATE`, `MESSAGE_CREATE`)
      if (typeof record['t'] === 'string' && asObj(record['d']) !== undefined) {
        const eventType = record['t']
        if (
          eventType !== 'C2C_MESSAGE_CREATE'
          && eventType !== 'GROUP_AT_MESSAGE_CREATE'
          && eventType !== 'AT_MESSAGE_CREATE'
          && eventType !== 'DIRECT_MESSAGE_CREATE'
          && eventType !== 'MESSAGE_CREATE'
        ) {
          return []
        }
        const d = asObj(record['d']) ?? {}
        const authorObj = asObj(d['author']) ?? {}
        const authorId = str(authorObj['user_openid']) || str(authorObj['member_openid']) || str(authorObj['id']) || 'qq-user'
        const isGroup = eventType === 'GROUP_AT_MESSAGE_CREATE' || typeof d['group_openid'] === 'string'
        const chat = isGroup && str(d['group_openid']) !== '' ? str(d['group_openid'])
          : str(d['channel_id']) !== '' ? str(d['channel_id']) : authorId
        const msgId = str(d['id']) || str(record['id'])
        const parts: string[] = []
        let messageType = 'text'
        if (str(d['content']) !== '') parts.push(str(d['content']))
        const atts = Array.isArray(d['attachments']) ? d['attachments'] : []
        for (const rawAtt of atts) {
          const att = asObj(rawAtt)
          if (att === undefined) continue
          const ct = str(att['content_type'])
          messageType = ct.startsWith('image/') ? 'image' : ct.startsWith('audio/') ? 'voice' : ct.startsWith('video/') ? 'video' : 'file'
          parts.push(`[附件: ${str(att['filename']) || str(att['url']) || messageType}]`)
        }
        return buildInboundEvent({
          id: str(record['id']) || msgId,
          chat,
          author: authorId,
          ...(str(authorObj['username']) !== '' ? { authorName: str(authorObj['username']) } : {}),
          text: parts.join(' ').trim() || '[QQ消息]',
          messageType,
          at: parseTimestampMs(d['timestamp']),
          messageId: msgId,
          group: isGroup,
        })
      }

      // 5. WeChat Hook (`shuziyuxingxing-stack/wechat-hook`, `aixed/WeChat-Hook`, Gewechat, WeChatFerry) JSON delivery
      if (record['wxid'] !== undefined || record['roomid'] !== undefined || record['fromUser'] !== undefined || record['talker'] !== undefined) {
        const room = str(record['roomid'] ?? record['roomId'] ?? record['chatroom'] ?? record['chatroomId'])
        const from = str(record['sender'] ?? record['fromUser'] ?? record['wxid'] ?? record['talker'])
        const chat = room !== '' ? room : (str(record['talker']) || from)
        const isGroup = room !== '' || chat.endsWith('@chatroom') || record['isGroup'] === true
        const decoded = decodeWechatHookMessage(record)
        const msgId = str(record['msgId'] ?? record['id'] ?? record['newMsgId']) || `${chat}-${str(record['timestamp'] ?? record['createTime'])}`
        const authorName = str(record['senderName'] ?? record['nickName'] ?? record['remark']) || undefined
        const chatName = str(record['roomName'] ?? record['chatName'] ?? record['groupName']) || undefined
        return buildInboundEvent({
          id: msgId,
          chat,
          ...(chatName === undefined ? {} : { chatName }),
          author: from || chat,
          ...(authorName === undefined ? {} : { authorName }),
          text: decoded.text,
          messageType: decoded.messageType,
          at: parseTimestampMs(record['timestamp'] ?? record['createTime'] ?? record['at']),
          messageId: msgId,
          group: isGroup,
        })
      }

      // 6. Telegram Bot API Update JSON
      if (record['update_id'] !== undefined) {
        const tgMsg = asObj(record['message']) ?? asObj(record['edited_message']) ?? asObj(record['channel_post'])
        if (tgMsg === undefined) return []
        const chatObj = asObj(tgMsg['chat']) ?? {}
        const fromObj = asObj(tgMsg['from']) ?? {}
        const chat = str(chatObj['id'])
        const chatTitle = str(chatObj['title']) || str(chatObj['username']) || undefined
        const authorName = [str(fromObj['first_name']), str(fromObj['last_name'])].filter(Boolean).join(' ')
          || str(fromObj['username']) || str(fromObj['id']) || 'telegram-user'
        const decoded = decodeTelegramMessage(tgMsg)
        const msgId = str(tgMsg['message_id']) || str(record['update_id'])
        const chatType = str(chatObj['type'])
        return buildInboundEvent({
          id: `tg:${str(record['update_id'])}`,
          chat,
          ...(chatTitle === undefined ? {} : { chatName: chatTitle }),
          author: str(fromObj['id']) || authorName,
          authorName,
          text: decoded.text,
          messageType: decoded.messageType,
          at: parseTimestampMs(tgMsg['date']),
          messageId: msgId,
          group: chatType === 'group' || chatType === 'supergroup',
        })
      }

      // 7. DingTalk Robot callback JSON (`conversationId`, `senderStaffId`/`senderNick`, `msgtype`)
      if (record['conversationId'] !== undefined && record['msgtype'] !== undefined) {
        const decoded = decodeDingTalkMessage(record)
        const msgId = str(record['msgId']) || `${str(record['conversationId'])}-${str(record['createAt'])}`
        const isGroup = record['conversationType'] === '2' || record['conversationType'] === 2
        return buildInboundEvent({
          id: msgId,
          chat: str(record['conversationId']),
          ...(str(record['conversationTitle']) !== '' ? { chatName: str(record['conversationTitle']) } : {}),
          author: str(record['senderStaffId']) || str(record['senderId']) || 'dingtalk-user',
          ...(str(record['senderNick']) !== '' ? { authorName: str(record['senderNick']) } : {}),
          text: decoded.text,
          messageType: decoded.messageType,
          at: parseTimestampMs(record['createAt']),
          messageId: msgId,
          group: isGroup,
        })
      }

      // 8. LINE Messaging API webhook (`events: [{ type: 'message', source, message }]`)
      if (Array.isArray(record['events'])) {
        const out: AppEvent[] = []
        for (const rawEv of record['events']) {
          const ev = asObj(rawEv)
          if (ev === undefined || ev['type'] !== 'message') continue
          const src = asObj(ev['source']) ?? {}
          const msg = asObj(ev['message']) ?? {}
          const kind = str(msg['type']) || 'text'
          const chat = str(src['groupId']) || str(src['roomId']) || str(src['userId'])
          const author = str(src['userId']) || chat
          const text = kind === 'text' ? str(msg['text'])
            : kind === 'file' ? `[文件: ${str(msg['fileName']) || str(msg['id'])}]`
              : kind === 'location' ? `[位置: ${str(msg['title']) || str(msg['address'])}]`
                : `[${kind}: ${str(msg['id'])}]`
          const msgId = str(msg['id']) || str(ev['webhookEventId'])
          out.push(...buildInboundEvent({
            id: str(ev['webhookEventId']) || msgId,
            chat,
            author,
            text,
            messageType: kind,
            at: parseTimestampMs(ev['timestamp']),
            messageId: msgId,
            group: src['type'] === 'group' || src['type'] === 'room',
          }))
        }
        return out
      }

      // 9. Meta WhatsApp Business Cloud API & Messenger (`entry: [...]`)
      if (Array.isArray(record['entry'])) {
        const out: AppEvent[] = []
        for (const rawEntry of record['entry']) {
          const entry = asObj(rawEntry)
          if (entry === undefined) continue
          const changes = Array.isArray(entry['changes']) ? entry['changes'] : []
          for (const rawChange of changes) {
            const val = asObj(asObj(rawChange)?.['value'])
            const msgs = Array.isArray(val?.['messages']) ? val['messages'] : []
            for (const rawMsg of msgs) {
              const m = asObj(rawMsg)
              if (m === undefined) continue
              const kind = str(m['type']) || 'text'
              const from = str(m['from'])
              const text = kind === 'text' ? str(asObj(m['text'])?.['body'])
                : kind === 'image' ? `[图片: ${str(asObj(m['image'])?.['caption']) || str(asObj(m['image'])?.['id'])}]`
                  : kind === 'audio' ? `[语音: ${str(asObj(m['audio'])?.['id'])}]`
                    : kind === 'document' ? `[文件: ${str(asObj(m['document'])?.['filename']) || str(asObj(m['document'])?.['id'])}]`
                      : kind === 'location' ? `[位置: ${str(asObj(m['location'])?.['name']) || str(asObj(m['location'])?.['latitude'])}]`
                        : `[${kind}]`
              const mid = str(m['id'])
              out.push(...buildInboundEvent({
                id: mid,
                chat: from,
                author: from,
                text,
                messageType: kind,
                at: parseTimestampMs(m['timestamp']),
                messageId: mid,
              }))
            }
          }
          const messaging = Array.isArray(entry['messaging']) ? entry['messaging'] : []
          for (const rawM of messaging) {
            const m = asObj(rawM)
            const msg = asObj(m?.['message'])
            if (m === undefined || msg === undefined) continue
            const from = str(asObj(m['sender'])?.['id'])
            const atts = Array.isArray(msg['attachments']) ? msg['attachments'] : []
            const attLabels = atts.map(a => `[${str(asObj(a)?.['type']) || 'attachment'}]`).join(' ')
            const text = [str(msg['text']), attLabels].filter(Boolean).join(' ')
            const mid = str(msg['mid'])
            out.push(...buildInboundEvent({
              id: mid,
              chat: from,
              author: from,
              text: text || '[Messenger消息]',
              messageType: atts.length > 0 && str(msg['text']) === '' ? str(asObj(atts[0])?.['type']) || 'media' : 'text',
              at: parseTimestampMs(m['timestamp']),
              messageId: mid,
            }))
          }
        }
        return out
      }

      // 10. Viber Bot callback (`event: 'message', sender, message`)
      const viberMessage = record['event'] === 'message' ? asObj(record['message']) : undefined
      if (viberMessage !== undefined) {
        const sender = asObj(record['sender']) ?? {}
        const msg = viberMessage
        const kind = str(msg['type']) || 'text'
        const text = kind === 'text' ? str(msg['text'])
          : kind === 'file' ? `[文件: ${str(msg['file_name']) || str(msg['media'])}]`
            : kind === 'picture' ? `[图片: ${str(msg['text']) || str(msg['media'])}]`
              : `[${kind}]`
        const mid = str(record['message_token']) || `${str(sender['id'])}-${str(record['timestamp'])}`
        return buildInboundEvent({
          id: mid,
          chat: str(sender['id']),
          author: str(sender['id']),
          ...(str(sender['name']) !== '' ? { authorName: str(sender['name']) } : {}),
          text,
          messageType: kind,
          at: parseTimestampMs(record['timestamp']),
          messageId: mid,
        })
      }

      // 11. BlueBubbles iMessage webhook (`type: 'new-message', data: { guid, text, chats, handle, attachments }`)
      if (record['type'] === 'new-message' && asObj(record['data']) !== undefined) {
        const d = asObj(record['data']) ?? {}
        const chatsArr = Array.isArray(d['chats']) ? d['chats'] : []
        const firstChat = asObj(chatsArr[0])
        const chatGuid = str(firstChat?.['guid']) || str(d['chatGuid'])
        const sender = d['isFromMe'] === true ? 'self' : (str(asObj(d['handle'])?.['address']) || 'iMessage')
        const atts = Array.isArray(d['attachments']) ? d['attachments'] : []
        const attText = atts.map(a => `[附件: ${str(asObj(a)?.['transferName']) || str(asObj(a)?.['mimeType']) || 'media'}]`).join(' ')
        const text = [str(d['text']), attText].filter(Boolean).join(' ')
        const mid = str(d['guid'])
        return buildInboundEvent({
          id: mid,
          chat: chatGuid,
          ...(str(firstChat?.['displayName']) !== '' ? { chatName: str(firstChat?.['displayName']) } : {}),
          author: sender,
          text: text || '[iMessage]',
          messageType: atts.length > 0 && str(d['text']) === '' ? 'media' : 'text',
          at: parseTimestampMs(d['dateCreated']),
          messageId: mid,
          group: chatGuid.includes(';+;'),
        })
      }

      // 12. Documented direct JSON envelope: { id, chat, author, text, timestamp?, group?, messageType?, chatName? }
      const direct = z.object({
        id: z.union([z.string().min(1), z.number()]).transform(String),
        chat: z.string().min(1),
        chatName: z.string().optional(),
        author: z.string().min(1).default('member'),
        authorName: z.string().optional(),
        text: z.string().min(1),
        messageType: z.string().optional(),
        timestamp: z.union([z.string(), z.number()]).optional(),
        group: z.boolean().optional(),
      }).safeParse(record)
      if (!direct.success) {
        throw new IntegrationError('Unrecognized chat webhook event payload', 'INTEGRATION_BAD_ANSWER')
      }
      return buildInboundEvent({
        id: direct.data.id,
        chat: direct.data.chat,
        ...(direct.data.chatName === undefined ? {} : { chatName: direct.data.chatName }),
        author: direct.data.author,
        ...(direct.data.authorName === undefined ? {} : { authorName: direct.data.authorName }),
        text: direct.data.text,
        ...(direct.data.messageType === undefined ? {} : { messageType: direct.data.messageType }),
        at: parseTimestampMs(direct.data.timestamp),
        messageId: direct.data.id,
        ...(direct.data.group === true ? { group: true } : {}),
      })
    },
  }
}

/**
 * Compute a deterministic short SHA-256 hex digest of a sorted directory (groups + contacts) for live change detection.
 * @param items - list of `{ id, name }` entries.
 * @returns 16-character hex digest.
 */
export function directoryDigest(items: readonly { readonly id: string; readonly name: string }[]): string {
  const canonical = [...items]
    .map(item => `${item.id}\0${item.name}`)
    .sort()
    .join('\n')
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16)
}
