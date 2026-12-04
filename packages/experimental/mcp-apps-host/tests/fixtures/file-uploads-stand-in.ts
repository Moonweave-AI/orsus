/**
 * Snapshot-composition stand-in for the `fileUploads` service, which the Session controller injects
 * but whose web transport the headless profile does not run. The MCP Apps flow never stages uploads.
 */
import { Service, type Context } from '@moonweaveai/cordis'

/** Provides `ctx.fileUploads` with an agent-resolver registration that does nothing. */
export default class FileUploadsStandIn extends Service {
  /** @param ctx - plugin context that receives the service. */
  constructor(ctx: Context) {
    super(ctx, 'fileUploads')
  }

  /**
   * Accepts the Session controller's resolver registration.
   * @returns a disposer that does nothing.
   */
  registerAgentResolver(): () => void {
    return () => {}
  }
}
