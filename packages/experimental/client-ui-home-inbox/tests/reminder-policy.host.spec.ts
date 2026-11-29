/** Schedule reminders set over RPC are limited to the authenticated member and the members of their Space. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { ScheduleReminderPolicy } from '@moonweaveai/dsh-schedule'
import { registerScheduleReminderPolicy } from '../src/inbox/reminder-policy.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

async function mount(member: { spaceId: string; principalId: string } | undefined) {
  const ctx = new Context()
  roots.push(ctx)
  let policy: ScheduleReminderPolicy | undefined
  const dispose = vi.fn()
  ctx.provide('schedule', { registerReminderPolicy: (next: ScheduleReminderPolicy) => { policy = next; return dispose } } as never)
  ctx.provide('verifiedSpaceMember', (() => member) as never)
  ctx.provide('spaceRegistry', {
    listMembers: () => [
      { principalId: 'ada', status: 'active' }, { principalId: 'bob', status: 'active' }, { principalId: 'gone', status: 'removed' },
    ],
  } as never)
  registerScheduleReminderPolicy(ctx)
  const check = (from: string, to: string[], remote = true) => policy?.({ from, to }, remote ? { peer: {} } as never : undefined)
  return { check, dispose, ctx }
}

it('accepts a member sending to Space members and trusts in-process callers', async () => {
  const { check } = await mount({ spaceId: 's', principalId: 'ada' })
  expect(check('ada', ['bob'])).toBeUndefined()
  expect(check('anyone', ['stranger'], false)).toBeUndefined()
})

it('refuses a sender other than the caller, an outsider or removed recipient, and a caller who is no member', async () => {
  const { check } = await mount({ spaceId: 's', principalId: 'ada' })
  expect(check('bob', ['bob'])).toMatch(/name of the member/u)
  expect(check('ada', ['bob', 'stranger'])).toMatch(/member of the Space/u)
  expect(check('ada', ['gone'])).toMatch(/member of the Space/u)
  const anonymous = await mount(undefined)
  expect(anonymous.check('ada', ['bob'])).toMatch(/signed-in Space member/u)
})

it('removes the policy with its context', async () => {
  const { dispose, ctx } = await mount({ spaceId: 's', principalId: 'ada' })
  await ctx.fiber.dispose()
  expect(dispose).toHaveBeenCalled()
})
