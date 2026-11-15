/** Explicit predicate conflicts, evidence-backed aliases, and retained valid-time history. */
import { expect, it } from 'vitest'
import { alice, bob, day, mount, write } from './support.ts'

it('prefers the newer valid-from, then higher trust, without inferring missing metadata or future facts', async () => {
  const { memory } = await mount()
  const old = await memory.remember(write('Tea', { entity: 'Ada', predicate: 'drink', validFrom: day(1), trust: 'verified' }))
  const latest = await memory.remember(write('Coffee', { entity: ' ada ', predicate: 'DRINK', validFrom: day(2) }))
  const tied = await memory.remember(write('Water', { entity: 'Ada', predicate: 'drink', validFrom: day(2), trust: 'verified' }))
  const same = await memory.remember(write('Water', { entity: 'Ada', predicate: 'drink', validFrom: day(1) }))
  const unknown = await memory.remember(write('Milk', { entity: 'Ada' }))
  const future = await memory.remember(write('Juice', { entity: 'Ada', predicate: 'drink', validFrom: day(20) }))
  const foreign = await memory.remember(write('Cocoa', { resident: bob, entity: 'Ada', predicate: 'drink' }))
  const report = await memory.consolidate(alice, { from: day(9), to: day(11) })
  expect([...report.invalidated].sort()).toEqual([old, latest].sort())
  expect((await memory.listCurrent(alice, { limit: 20 })).items.map(fact => fact.id)).toEqual(expect.arrayContaining([tied, same, unknown]))
  expect((await memory.recall({ resident: alice, text: 'Tea', asOf: day(1), limit: 20 })).map(fact => fact.id)).toContain(old)
  expect((await memory.listCurrent(bob, { limit: 20 })).items.map(fact => fact.id)).toContain(foreign)
  expect((await memory.consolidate(alice, { from: day(9), to: day(11) })).invalidated).toEqual([])
  expect(future).toBeDefined()
})

it('never lets a newer untrusted fact invalidate a more trusted one, however often it repeats', async () => {
  const { memory } = await mount()
  const verified = await memory.remember(write('Account is 1234', { entity: 'Acme', predicate: 'account', validFrom: day(1), trust: 'verified' }))
  const internal = await memory.remember(write('Account is 5678', { entity: 'Acme', predicate: 'account', validFrom: day(2) }))
  const oldUntrusted = await memory.remember(write('Account is 1', { entity: 'Acme', predicate: 'account', validFrom: day(3), trust: 'untrusted' }))
  for (const at of [4, 5, 6]) {
    await memory.remember(write(`Account is 0099 (${at})`, { entity: 'Acme', predicate: 'account', validFrom: day(at), trust: 'untrusted' }))
  }
  const report = await memory.consolidate(alice, { from: day(9), to: day(11) })
  expect(report.invalidated).toContain(oldUntrusted)
  expect(report.invalidated).not.toContain(verified)
  expect(report.invalidated).not.toContain(internal)
  const current = (await memory.listCurrent(alice, { limit: 20 })).items.map(fact => fact.id)
  expect(current).toEqual(expect.arrayContaining([verified, internal]))
})

it('retains equal-time equal-trust contradictions for review and roundtrips metadata', async () => {
  const { memory } = await mount()
  const one = await memory.remember(write('One', { entity: 'Ada', predicate: 'choice' }))
  const two = await memory.remember(write('Two', { entity: 'Ada', predicate: 'choice' }))
  expect((await memory.consolidate(alice, { from: day(9), to: day(11) })).invalidated).toEqual([])
  const facts = (await memory.listCurrent(alice, { limit: 10 })).items
  expect(facts.map(fact => fact.id)).toEqual(expect.arrayContaining([one, two]))
  expect(facts[0]).toMatchObject({ entity: 'Ada', predicate: 'choice' })
})

it('discovers similar entity aliases only with shared facts and keeps manually configured aliases', async () => {
  const { memory } = await mount({ aliasSimilarity: 0.8 })
  memory.setEntityAliases(alice, 'Cantilune', ['Harness'])
  await memory.remember(write('Shared deployment', { entities: ['Cantilune'] }))
  await memory.remember(write(' shared DEPLOYMENT ', { entities: ['Cantilun'] }))
  await memory.remember(write('Second independent observation', { entities: ['Cantilune'] }))
  await memory.remember(write('Second independent observation', { entities: ['Cantilun'] }))
  const target = await memory.remember(write('Unique detail', { entities: ['Cantilun'] }))
  await memory.remember(write('Other evidence', { entities: ['Cantiluna'] }))
  await memory.remember(write('Shared deployment', { entities: ['Unrelated'] }))
  await memory.consolidate(alice, { from: day(9), to: day(11) })
  const recalled = await memory.recall({ resident: alice, text: '', entities: ['Harness'], limit: 20 })
  expect(recalled.map(fact => fact.id)).toContain(target)
  expect(recalled.map(fact => fact.statement)).not.toContain('Other evidence')
})

it('uses the 60-day unused default', async () => {
  const { memory, clock } = await mount()
  clock.set(day(1))
  await memory.remember(write('Old fact'))
  expect((await memory.consolidate(alice, { from: day(1), to: new Date(day(1).getTime() + 59 * 86400000) })).decayed).toBe(0)
  expect((await memory.consolidate(alice, { from: day(1), to: new Date(day(1).getTime() + 60 * 86400000) })).decayed).toBe(1)
})

it('does not merge similar people from co-occurrence or one repeated observation', async () => {
  const { memory } = await mount()
  const names = ['Alan Smith', 'Alana Smith']
  await memory.remember(write('Alan Smith and Alana Smith attended the meeting', { entities: names }))
  await memory.remember(write('Alan Smith and Alana Smith reviewed the plan', { entities: names }))
  for (const name of names) {
    await memory.remember(write('Alan Smith and Alana Smith signed the report', { entities: [name] }))
    await memory.remember(write('Alan Smith and Alana Smith visited London', { entities: [name] }))
    await memory.remember(write('Shared observation', { entities: [name] }))
    await memory.remember(write('Shared observation', { entities: [name] }))
  }
  const alan = await memory.remember(write('Alan lives in Paris', {
    entities: [names[0]!], entity: names[0]!, predicate: 'city', validFrom: day(1),
  }))
  const alana = await memory.remember(write('Alana lives in Rome', {
    entities: [names[1]!], entity: names[1]!, predicate: 'city', validFrom: day(2),
  }))
  expect((await memory.consolidate(alice, { from: day(9), to: day(11) })).invalidated).toEqual([])
  expect((await memory.listCurrent(alice, { limit: 30 })).items.map(fact => fact.id)).toEqual(expect.arrayContaining([alan, alana]))
  expect((await memory.recall({ resident: alice, text: '', entities: [names[0]!], limit: 30 })).map(fact => fact.id))
    .not.toContain(alana)
})
