/**
 * Snapshot stand-in for an owner-entered prompt. The headless runner submits its task as an unverified `user`
 * message, which would lower the Session before any tool runs; this scenario must lower it only through the fetched
 * page, so the prompt carries the owner mark that the Session controller stamps on a prompt from an owner Peer.
 */

/** Cordis plugin name. */
export const name = 'owner-prompt-fixture'

/** Request id the stamped prompt carries; the taint plugin requires a string `rpcId` beside `ownerEntry`. */
const RPC_ID = 'snapshot-owner-prompt'

/**
 * Stamp every follow-up an Agent accepts with the owner mark.
 * @param ctx - Cordis context; the listener is removed with the fiber.
 */
export function apply(ctx) {
  ctx.on('agent/created', ({ agent }) => {
    const followup = agent.followup.bind(agent)
    agent.followup = (message) => {
      followup({ ...message, source: { ...message.source, ownerEntry: true, rpcId: RPC_ID } })
    }
  })
}
