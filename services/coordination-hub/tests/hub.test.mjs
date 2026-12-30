import assert from 'node:assert/strict'
import test from 'node:test'
import { createCoordinationHubServer } from '../src/server.mjs'

test('coordination hub boots on HTTP and completes auth, space sync, invitations, and member management', async (t) => {
  const hub = await createCoordinationHubServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: ':memory:',
    ticketKey: 'test-vps-ticket-key-123456',
    allowHttpOrigin: true,
  })
  t.after(async () => { await hub.close() })

  // 1. Health & well-known discovery
  const wellKnown = await fetch(`${hub.origin}/.well-known/orsus-coordination`)
  assert.equal(wellKnown.status, 200)
  const meta = await wellKnown.json()
  assert.equal(meta.ok, true)
  assert.equal(meta.service, 'orsus-coordination-hub')
  assert.equal(meta.version, 1)
  assert.deepEqual(meta.features, ['auth', 'spaces', 'invitations'])

  // 2. Register Owner (Alice) & Member (Bob)
  const aliceReg = await fetch(`${hub.origin}/email/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'alice@example.com', password: 'password-alice-123' }),
  })
  assert.equal(aliceReg.status, 200)
  const alice = await aliceReg.json()
  assert.equal(alice.handle, 'alice')
  assert.deepEqual(alice.providers, ['email'])
  assert.equal(typeof alice.hubToken, 'string')

  const bobReg = await fetch(`${hub.origin}/email/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'bob@example.com', password: 'password-bob-123' }),
  })
  assert.equal(bobReg.status, 200)
  const bob = await bobReg.json()

  // 3. Alice syncs a Space
  const syncAlice = await fetch(`${hub.origin}/spaces/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${alice.hubToken}` },
    body: JSON.stringify({
      profile: { name: 'Alice Chen', handle: 'alicechen' },
      spaces: [{ id: 'space-alpha', title: 'Alpha Team' }],
    }),
  })
  assert.equal(syncAlice.status, 200)
  const aliceSynced = await syncAlice.json()
  assert.equal(aliceSynced.spaces.length, 1)
  assert.equal(aliceSynced.spaces[0].id, 'space-alpha')
  assert.equal(aliceSynced.spaces[0].members[0].handle, 'alicechen')
  assert.equal(aliceSynced.spaces[0].members[0].role, 'owner')

  // 4. Alice invites Bob by email
  const createInvite = await fetch(`${hub.origin}/spaces/space-alpha/invitations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${alice.hubToken}` },
    body: JSON.stringify({ email: 'bob@example.com', role: 'member' }),
  })
  assert.equal(createInvite.status, 201)
  const { invitation } = await createInvite.json()
  assert.equal(invitation.spaceId, 'space-alpha')
  assert.equal(invitation.email, 'bob@example.com')

  // Public preview works before accept
  const preview = await fetch(`${hub.origin}/invitations/${invitation.token}`)
  assert.equal(preview.status, 200)
  const previewData = await preview.json()
  assert.equal(previewData.invitation.spaceTitle, 'Alpha Team')

  // 5. Bob calls /spaces/sync and auto-claims the email-matched invitation
  const syncBob = await fetch(`${hub.origin}/spaces/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${bob.hubToken}` },
    body: JSON.stringify({ profile: { name: 'Bob Wu' }, spaces: [] }),
  })
  assert.equal(syncBob.status, 200)
  const bobSynced = await syncBob.json()
  assert.equal(bobSynced.spaces.length, 1)
  assert.equal(bobSynced.spaces[0].members.length, 2)

  // 6. Alice promotes Bob to admin
  const patchBob = await fetch(`${hub.origin}/spaces/space-alpha/members/${bob.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${alice.hubToken}` },
    body: JSON.stringify({ role: 'admin' }),
  })
  assert.equal(patchBob.status, 200)
  assert.equal((await patchBob.json()).member.role, 'admin')

  // 7. Self-delete is strictly rejected with 400
  const selfDelete = await fetch(`${hub.origin}/spaces/space-alpha/members/${alice.id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${alice.hubToken}` },
  })
  assert.equal(selfDelete.status, 400)

  // 8. Alice removes Bob cleanly
  const removeBob = await fetch(`${hub.origin}/spaces/space-alpha/members/${bob.id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${alice.hubToken}` },
  })
  assert.equal(removeBob.status, 200)
  assert.equal((await removeBob.json()).ok, true)

  // 9. Canonical /v1/* routes: open single-use invite redeemed by a completely different email, then invalidated
  const createV1Space = await fetch(`${hub.origin}/v1/spaces`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${alice.hubToken}` },
    body: JSON.stringify({ id: 'space-v1', title: 'V1 Workspace' }),
  })
  assert.equal(createV1Space.status, 201)

  const openInviteRes = await fetch(`${hub.origin}/v1/spaces/space-v1/invites`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${alice.hubToken}` },
    body: JSON.stringify({ role: 'member' }),
  })
  assert.equal(openInviteRes.status, 201)
  const { invite } = await openInviteRes.json()
  assert.equal(invite.email, null)

  // Bob redeems via Cookie token with a completely different email
  const acceptRes = await fetch(`${hub.origin}/v1/invites/${invite.token}/accept`, {
    method: 'POST',
    headers: { cookie: `orsus_hub_token=${encodeURIComponent(bob.hubToken)}` },
  })
  assert.equal(acceptRes.status, 200)
  const accepted = await acceptRes.json()
  assert.equal(accepted.spaceId, 'space-v1')
  assert.equal(accepted.member.email, 'bob@example.com')

  // Replaying the same single-use invite token returns 410 Gone
  const replayRes = await fetch(`${hub.origin}/v1/invites/${invite.token}/accept`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bob.hubToken}` },
  })
  assert.equal(replayRes.status, 410)

  // GET /v1/me and GET /v1/spaces/:id/members isolate Alice and Bob cleanly
  const aliceMe = await (await fetch(`${hub.origin}/v1/me`, { headers: { authorization: `Bearer ${alice.hubToken}` } })).json()
  const bobMe = await (await fetch(`${hub.origin}/v1/me`, { headers: { authorization: `Bearer ${bob.hubToken}` } })).json()
  assert.equal(aliceMe.email, 'alice@example.com')
  assert.equal(bobMe.email, 'bob@example.com')
  const membersV1 = await (await fetch(`${hub.origin}/v1/spaces/space-v1/members`, { headers: { authorization: `Bearer ${alice.hubToken}` } })).json()
  assert.equal(membersV1.members.length, 2)
})
