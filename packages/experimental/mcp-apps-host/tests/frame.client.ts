/** Test frame: a real iframe window plus helpers that deliver app messages the way a browser would. */
import { vi } from 'vitest'

/** Mount an iframe and spy on messages the host posts to it. */
export function mountFrame() {
  const element = document.createElement('iframe')
  document.body.append(element)
  const contentWindow = element.contentWindow as Window
  const posted = vi.spyOn(contentWindow, 'postMessage')
  return {
    element,
    contentWindow,
    posted,
    /** Messages posted to the app, in order. */
    sent: (): Record<string, unknown>[] => posted.mock.calls.map(call => call[0] as Record<string, unknown>),
    /** Deliver one message to the chat window as the browser would for a sandboxed frame. */
    fromApp: (data: unknown, overrides: { source?: MessageEventSource | null; origin?: string } = {}): void => {
      window.dispatchEvent(new MessageEvent('message', {
        data, origin: overrides.origin ?? 'null', source: 'source' in overrides ? overrides.source ?? null : contentWindow,
      }))
    },
    remove: (): void => { element.remove() },
  }
}

/** Let queued promise continuations run. */
export const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

/** A loaded app view with the default frame bounds and a fixed host version. */
export function appView(html: string) {
  return { server: 'demo', html, frame: { minHeight: 80, initialHeight: 320, maxHeight: 1000 }, hostVersion: '1.2.3' }
}
