import { expect, it } from 'vitest'
import { parseOrgRoute } from '../src/client/route.ts'

it.each([
  ['#/org/new-agent', { action: 'new-agent' }],
  ['#/org/invite?from=home', { action: 'invite' }],
  ['#/org/configure/a%201', { action: 'configure', target: 'a 1' }],
  ['#/org/peek/a1', { action: 'peek', target: 'a1' }],
  ['#/org/peek-human/u1', { action: 'peek', target: 'u1' }],
  ['#/org', undefined],
  ['#/org/peek', undefined],
  ['#/org/other/x', undefined],
  ['#/work/peek/a1', undefined],
])('reads %s', (hash, route) => {
  expect(parseOrgRoute(hash)).toEqual(route)
})
