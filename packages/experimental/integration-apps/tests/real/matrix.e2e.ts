/**
 * Matrix against a real local Conduit homeserver. Runs only when `MATRIX_URL` and `MATRIX_TOKEN` are set
 * (with optional `MATRIX_USER` verified against `account/whoami`).
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { matrix } from '../../src/apps/matrix.ts'
import { appContext, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

interface MessageRow {
  readonly eventId: string
  readonly sender: string
  readonly type: string
  readonly body: string
  readonly at: string
}

interface RecentRow extends MessageRow {
  readonly roomId: string
  readonly room: string
}

describe.skipIf(env('MATRIX_URL') === '' || env('MATRIX_TOKEN') === '')('a real Matrix server', () => {
  const context = (token = env('MATRIX_TOKEN'), maxItems = 50) =>
    appContext(matrix, { baseUrl: env('MATRIX_URL'), values: { token }, maxItems })

  it('checks sign-in, covers every read and write, pagination, presentation, not-found, and polling', async () => {
    // Sign-in accepted and refused.
    const { account, version } = await matrix.check(context())
    expect(account).toMatch(/^@[^:\s]+:\S+$/u)
    if (env('MATRIX_USER') !== '') expect(account).toBe(env('MATRIX_USER'))
    expect(version).toMatch(/^v\d+\./u)
    await expect(matrix.check(context('syt_invalid_token_000000000000'))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })

    const serverHost = account.slice(account.indexOf(':') + 1)
    const marker = `check-${Date.now()}`
    const createdRooms: string[] = []

    try {
      // Create a private room and read it back via rooms.list and rooms.read.
      const roomName = `Check Room ${marker}`
      const roomTopic = `Topic for ${marker}`
      const created = await run(matrix, 'rooms.create', {
        name: roomName,
        topic: roomTopic,
        visibility: 'private',
      }, context())
      const { roomId } = created.data as { roomId: string; name: string }
      createdRooms.push(roomId)
      expect(roomId).toMatch(/^![^\s/]+$/u)

      const roomsList = await run(matrix, 'rooms.list', {}, context())
      expect(roomsList.data).toEqual(expect.arrayContaining([{ roomId }]))
      expect(roomsList.more).toBe(false)

      // Limit truncation on rooms.list when at least two rooms exist.
      const oneRoom = await run(matrix, 'rooms.list', {}, context(undefined, 1))
      expect(oneRoom.data).toHaveLength(1)
      expect(oneRoom.more).toBe((roomsList.data as readonly unknown[]).length > 1)

      const roomRead = await run(matrix, 'rooms.read', { roomId }, context())
      expect(roomRead.data).toEqual({
        roomId,
        name: roomName,
        topic: roomTopic,
        alias: '',
        encrypted: false,
        members: 1,
      })

      // Send text, notice, and reply messages and read them back.
      const firstBody = `First ${marker}`
      const noticeBody = `Notice ${marker}`
      const replyBody = `Reply ${marker}`
      const sent1 = await run(matrix, 'messages.send', { roomId, body: firstBody }, context())
      const { eventId: ev1 } = sent1.data as { roomId: string; eventId: string }
      const sent2 = await run(matrix, 'messages.send', { roomId, body: noticeBody, msgtype: 'm.notice' }, context())
      const { eventId: ev2 } = sent2.data as { roomId: string; eventId: string }
      const sent3 = await run(matrix, 'messages.send', { roomId, body: replyBody, replyTo: ev1 }, context())
      const { eventId: ev3 } = sent3.data as { roomId: string; eventId: string }
      expect(ev1).toMatch(/^\$[^\s/]+$/u)
      expect(ev2).toMatch(/^\$[^\s/]+$/u)
      expect(ev3).toMatch(/^\$[^\s/]+$/u)

      const listedBack = await run(matrix, 'messages.list', { roomId, direction: 'b' }, context())
      const listedBackRows = listedBack.data as object[] as readonly MessageRow[]
      expect(listedBack.more).toBe(false)
      expect(listedBackRows.map(row => [row.eventId, row.sender, row.type, row.body])).toEqual([
        [ev3, account, 'm.text', replyBody],
        [ev2, account, 'm.notice', noticeBody],
        [ev1, account, 'm.text', firstBody],
      ])
      expect(Number.isNaN(Date.parse(listedBackRows[0]?.at ?? ''))).toBe(false)

      // Forward order with small maxItems must skip creation state events on Conduit.
      const listedFwdSmall = await run(matrix, 'messages.list', { roomId, direction: 'f' }, context(undefined, 2))
      const listedFwdRows = listedFwdSmall.data as object[] as readonly MessageRow[]
      expect(listedFwdSmall.more).toBe(true)
      expect(listedFwdRows.map(row => [row.eventId, row.body])).toEqual([
        [ev1, firstBody],
        [ev2, noticeBody],
      ])

      // Recent messages snapshot sees the newly created room and newest-first messages.
      const recent1 = await run(matrix, 'messages.recent', {}, context())
      const recent1Rows = recent1.data as object[] as readonly RecentRow[]
      expect(recent1Rows.filter(row => row.roomId === roomId).map(row => [row.eventId, row.room, row.body])).toEqual([
        [ev3, roomName, replyBody],
        [ev2, roomName, noticeBody],
        [ev1, roomName, firstBody],
      ])

      // Second consecutive messages.recent after a new message must not return Conduit's stale initial sync.
      const freshBody = `Fresh ${marker}`
      const sent4 = await run(matrix, 'messages.send', { roomId, body: freshBody }, context())
      const { eventId: ev4 } = sent4.data as { roomId: string; eventId: string }
      const recent2 = await run(matrix, 'messages.recent', {}, context())
      expect((recent2.data as object[] as readonly RecentRow[]).map(row => row.eventId)).toContain(ev4)

      // Redact a message (with reason) and verify its content is cleared on read-back.
      const redacted = await run(matrix, 'messages.redact', { roomId, eventId: ev2, reason: `Cleanup ${marker}` }, context())
      expect(redacted.data).toMatchObject({ roomId, redactedEventId: ev2 })
      expect((redacted.data as { eventId: string }).eventId).toMatch(/^\$[^\s/]+$/u)

      const afterRedact = await run(matrix, 'messages.list', { roomId, direction: 'b' }, context())
      const redactedRow = (afterRedact.data as object[] as readonly MessageRow[]).find(row => row.eventId === ev2)
      expect(redactedRow).toMatchObject({ eventId: ev2, sender: account, type: 'm.room.message', body: '' })

      // Redact without reason as well.
      const redactedNoReason = await run(matrix, 'messages.redact', { roomId, eventId: ev4 }, context())
      expect(redactedNoReason.data).toMatchObject({ roomId, redactedEventId: ev4 })
      const recentAfterRedact = await run(matrix, 'messages.recent', {}, context())
      const recentRedacted = (recentAfterRedact.data as object[] as readonly RecentRow[]).find(row => row.eventId === ev4)
      expect(recentRedacted?.body).toBe('')

      // Automation polling: first poll empty (never reporting earlier messages), then only the new message, then nothing.
      const poll0 = await matrix.events?.poll?.(context(), undefined)
      expect(poll0?.events).toEqual([])
      expect(poll0?.cursor).toBeTruthy()

      const pollBody1 = `Poll-1 ${marker}`
      const pollSent1 = await run(matrix, 'messages.send', { roomId, body: pollBody1 }, context())
      const { eventId: pollEv1 } = pollSent1.data as { eventId: string }

      const poll1 = await matrix.events?.poll?.(context(), poll0?.cursor)
      expect(poll1?.events.map(event => [event.id, event.trigger, event.subject, event.actor, event.data['body']])).toEqual([
        [`message.received/${pollEv1}`, 'message.received', roomId, account, pollBody1],
      ])
      expect(poll1?.events[0]?.data).toMatchObject({
        roomId,
        eventId: pollEv1,
        sender: account,
        body: pollBody1,
        msgtype: 'm.text',
      })

      const pollQuiet = await matrix.events?.poll?.(context(), poll1?.cursor)
      expect(pollQuiet?.events).toEqual([])

      // Send one more message after a quiet poll to confirm cursor advancement stays live.
      const pollBody2 = `Poll-2 ${marker}`
      const pollSent2 = await run(matrix, 'messages.send', { roomId, body: pollBody2 }, context())
      const { eventId: pollEv2 } = pollSent2.data as { eventId: string }
      const poll2 = await matrix.events?.poll?.(context(), pollQuiet?.cursor)
      expect(poll2?.events.map(event => [event.id, event.data['body']])).toEqual([
        [`message.received/${pollEv2}`, pollBody2],
      ])
      const pollQuiet2 = await matrix.events?.poll?.(context(), poll2?.cursor)
      expect(pollQuiet2?.events).toEqual([])

      // Explicit `from` pagination token on messages.list using the earlier sync cursor.
      const sincePoll0 = await run(matrix, 'messages.list', { roomId, direction: 'f', from: poll0?.cursor }, context())
      expect((sincePoll0.data as object[] as readonly MessageRow[]).map(row => row.eventId)).toEqual([pollEv1, pollEv2])

      // rooms.join by room id and by room alias (#admins:<host> when present), verified in rooms.list.
      const joinedById = await run(matrix, 'rooms.join', { roomIdOrAlias: roomId }, context())
      expect(joinedById.data).toEqual({ roomId })
      const adminAlias = `#admins:${serverHost}`
      const adminJoin = await run(matrix, 'rooms.join', { roomIdOrAlias: adminAlias }, context())
      const { roomId: adminRoomId } = adminJoin.data as { roomId: string }
      expect((await run(matrix, 'rooms.list', {}, context())).data).toEqual(expect.arrayContaining([{ roomId: adminRoomId }]))
      const adminRead = await run(matrix, 'rooms.read', { roomId: adminRoomId }, context())
      expect(adminRead.data).toMatchObject({ roomId: adminRoomId, alias: adminAlias, encrypted: false })
      expect((adminRead.data as { members: number }).members).toBeGreaterThanOrEqual(2)

      // Create a public room too and verify visibility + clean leave.
      const pubRoomRes = await run(matrix, 'rooms.create', {
        name: `Public ${marker}`,
        visibility: 'public',
      }, context())
      const { roomId: pubRoomId } = pubRoomRes.data as { roomId: string }
      createdRooms.push(pubRoomId)
      expect((await run(matrix, 'rooms.read', { roomId: pubRoomId }, context())).data).toMatchObject({
        roomId: pubRoomId,
        name: `Public ${marker}`,
        members: 1,
      })
      await run(matrix, 'rooms.leave', { roomId: pubRoomId }, context())
      createdRooms.splice(createdRooms.indexOf(pubRoomId), 1)

      // Presentation live views, result forms, and scope list.
      const presentation = matrix.presentation
      expect(presentation).toBeDefined()
      if (presentation !== undefined) {
        for (const view of presentation.views) {
          const out = await run(matrix, view.operation, view.input, context())
          expect(Array.isArray(out.data) && out.data.length > 0, `view ${view.id} returned no rows`).toBe(true)
          const form = presentation.results[view.operation]
          expect(form, `missing result form for ${view.operation}`).toBeDefined()
          if (form !== undefined) {
            const row = (out.data as readonly unknown[])[0]
            for (const field of resultFields(form)) {
              expect(readField(row, field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
            }
          }
        }

        const readResults: Readonly<Record<string, unknown>> = {
          'rooms.list': roomsList.data,
          'rooms.read': roomRead.data,
          'messages.recent': recent2.data,
          'messages.list': listedBack.data,
        }
        for (const [opId, form] of Object.entries(presentation.results)) {
          const data = readResults[opId]
          const row: unknown = Array.isArray(data) ? data[0] : data
          for (const field of resultFields(form)) {
            expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
          }
        }

        const { scope } = presentation
        expect(scope).toBeDefined()
        if (scope !== undefined) {
          const choices = await run(matrix, scope.operation, scope.input, context())
          expect(Array.isArray(choices.data) && choices.data.length > 0).toBe(true)
          const rows = choices.data as readonly unknown[]
          for (const row of rows) {
            expect(readField(row, scope.value)).toBeDefined()
            if (scope.label !== undefined) expect(readField(row, scope.label)).toBeDefined()
          }
          expect(rows.map(row => readField(row, scope.value))).toContain(roomId)
        }
      }

      // Not-found and forbidden paths.
      await expect(run(matrix, 'rooms.join', { roomIdOrAlias: `#missing-${marker}:${serverHost}` }, context()))
        .rejects.toMatchObject({ problem: 'not-found', status: 404 })
      await expect(run(matrix, 'rooms.read', { roomId: `!missing-${marker}:${serverHost}` }, context()))
        .rejects.toMatchObject({ problem: 'forbidden', status: 403 })

      // Multi-page pagination (> 50 messages in a dedicated room, crossing page 1 -> page 2 in both directions).
      const pageRoomRes = await run(matrix, 'rooms.create', {
        name: `Paging ${marker}`,
        visibility: 'private',
      }, context())
      const { roomId: pageRoomId } = pageRoomRes.data as { roomId: string }
      createdRooms.push(pageRoomId)

      const totalMessages = 55
      const sentIds: string[] = []
      for (let index = 1; index <= totalMessages; index++) {
        const res = await run(matrix, 'messages.send', { roomId: pageRoomId, body: `Page msg ${index} ${marker}` }, context())
        sentIds.push((res.data as { eventId: string }).eventId)
      }

      const back51 = await run(matrix, 'messages.list', { roomId: pageRoomId, direction: 'b' }, context(undefined, 51))
      const back51Rows = back51.data as object[] as readonly MessageRow[]
      expect(back51Rows).toHaveLength(51)
      expect(back51.more).toBe(true)
      expect(new Set(back51Rows.map(row => row.eventId)).size).toBe(51)
      expect(back51Rows[0]?.eventId).toBe(sentIds[totalMessages - 1])
      expect(back51Rows[50]?.eventId).toBe(sentIds[totalMessages - 51])

      const backExact = await run(matrix, 'messages.list', { roomId: pageRoomId, direction: 'b' }, context(undefined, totalMessages))
      expect(backExact.data).toHaveLength(totalMessages)
      expect(backExact.more).toBe(false)

      const backAll = await run(matrix, 'messages.list', { roomId: pageRoomId, direction: 'b' }, context(undefined, 200))
      expect(backAll.data).toHaveLength(totalMessages)
      expect(backAll.more).toBe(false)

      const fwd51 = await run(matrix, 'messages.list', { roomId: pageRoomId, direction: 'f' }, context(undefined, 51))
      const fwd51Rows = fwd51.data as object[] as readonly MessageRow[]
      expect(fwd51Rows).toHaveLength(51)
      expect(fwd51.more).toBe(true)
      expect(new Set(fwd51Rows.map(row => row.eventId)).size).toBe(51)
      expect(fwd51Rows[0]?.eventId).toBe(sentIds[0])
      expect(fwd51Rows[50]?.eventId).toBe(sentIds[50])

      // Leave the rooms and verify read-back via rooms.list, rooms.read, and messages.recent.
      const leftMain = await run(matrix, 'rooms.leave', { roomId }, context())
      expect(leftMain.data).toEqual({ roomId, left: true })
      const leftPaging = await run(matrix, 'rooms.leave', { roomId: pageRoomId }, context())
      expect(leftPaging.data).toEqual({ roomId: pageRoomId, left: true })
      createdRooms.length = 0

      const roomsAfterLeave = await run(matrix, 'rooms.list', {}, context())
      const joinedIdsAfterLeave = (roomsAfterLeave.data as object[] as readonly { roomId: string }[]).map(row => row.roomId)
      expect(joinedIdsAfterLeave).not.toContain(roomId)
      expect(joinedIdsAfterLeave).not.toContain(pageRoomId)
      await expect(run(matrix, 'rooms.read', { roomId }, context())).rejects.toMatchObject({ problem: 'forbidden', status: 403 })
      const recentAfterLeave = await run(matrix, 'messages.recent', {}, context())
      expect((recentAfterLeave.data as object[] as readonly RecentRow[]).map(row => row.roomId)).not.toContain(roomId)
    } finally {
      for (const roomId of createdRooms) {
        await run(matrix, 'rooms.leave', { roomId }, context()).catch(() => undefined)
      }
    }
  })
})
