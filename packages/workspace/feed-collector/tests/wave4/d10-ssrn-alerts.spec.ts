/** SSRN subscriptions use exact publisher senders and issue subjects. */
import { expect, it } from 'vitest'
import { mailboxProfile, mailboxSelection } from '../../src/routes/mailbox-inputs.ts'

it('binds SSRN F2 to Legal Scholarship Network issue delivery in the owner mailbox', () => {
  const profile = mailboxProfile('SSRN')
  expect(profile?.inputFlows).toEqual(['F2'])
  if (!profile) throw new Error('Missing SSRN mailbox profile')
  expect(mailboxSelection(profile, 'F2', 'another-publisher@example.test')).toBeUndefined()
  expect(mailboxSelection(profile, 'F6', undefined)).toBeUndefined()
  const selection = mailboxSelection(profile, 'F2', undefined)
  expect(selection).toMatchObject({ sender: 'lsn@publish.ssrn.com', body: 'text', flow: 'F2' })
  expect(selection?.subject?.test('LSN Law & Society: Criminal Procedure eJournal, Vol. 12 No. 83, 09/12/2017')).toBe(true)
  expect(selection?.subject?.test('Victoria University of Wellington Legal Research Paper Series Vol. 11 No. 19')).toBe(true)
  expect(selection?.subject?.test('SSRN account and eJournal settings updated')).toBe(false)
  expect(selection?.subject?.test('Fwd: Law & Society eJournal, Vol. 12 No. 83')).toBe(false)
})

it('resolves only the documented Legal Scholarship and Economics networks', () => {
  const profile = mailboxProfile('SSRN')
  if (!profile) throw new Error('Missing SSRN mailbox profile')
  const legal = mailboxSelection(profile, 'F2', 'lsn')
  const economics = mailboxSelection(profile, 'F2', ' ERN ')
  expect(legal).toEqual(mailboxSelection(profile, 'F2', undefined))
  expect(economics).toMatchObject({ provider: 'gmx', sender: 'ern@publish.ssrn.com', body: 'text', flow: 'F2' })
  expect(economics?.subject?.test('ERN Public Economics: Publicly Provided Goods eJournal, Vol. 10 No. 8, 03/31/2015')).toBe(true)
  expect(economics?.subject?.test('ERN Korea Institute for International Economic Policy (KIEP) Research Paper Series, Vol. 1 No. 3, 12/19/2013')).toBe(true)
  expect(economics?.subject?.test('ERN upcoming events and issue alerts')).toBe(false)
  expect(mailboxSelection(profile, 'F2', 'ern@publish.ssrn.com')).toBeUndefined()
  expect(mailboxSelection(profile, 'F2', 'fen')).toBeUndefined()
})
