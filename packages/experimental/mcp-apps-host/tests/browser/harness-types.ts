/** Window members the browser harness publishes to the escape test. */
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/** One tool call the app card forwarded to the host. */
export interface HarnessCall { name: string; args: Record<string, JsonValue> }

/** One message event the chat page received, with whether the app frame was its source. */
export interface HarnessMessage { fromFrame: boolean; data: unknown }

declare global {
  interface Window {
    /** Mount one app document in the real app card. */
    mountApp(html: string): void
    /** Tool calls the card forwarded to the host. */
    harnessCalls: HarnessCall[]
    /** Every message event the chat page received. */
    harnessMessages: HarnessMessage[]
  }
}
