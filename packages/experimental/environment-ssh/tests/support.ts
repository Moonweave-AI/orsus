import type { SshAliasConfig, SshHelperLink, SshHelperLinkFactory } from '../src/index.ts'

export const GPU_ALIAS = 'gpu-box'

export const GPU_CONFIG: SshAliasConfig = {
  launch: { kind: 'executable' },
  helper: '/opt/cantilune/helper',
  helperHash: 'a'.repeat(64),
  workspace: '/srv/work',
}

export interface FakeLink extends SshHelperLink {
  readonly alias: string
  readonly requests: { method: string; params: unknown }[]
  disposals: number
}

export interface FakeLinks {
  readonly factory: SshHelperLinkFactory
  readonly opened: FakeLink[]
  /** Makes the next `open()` calls reject with this error until set back to `undefined`. */
  failWith: Error | undefined
  /** Holds every `open()` until the returned function is called. */
  hold(): () => void
  /** Makes `dispose()` of links opened from now on reject. */
  disposeFails: boolean
}

/** Fake SSH runtime: records opens, requests, and disposals without any process or network. */
export function createFakeLinks(): FakeLinks {
  let gate: Promise<void> | undefined
  const state: FakeLinks = {
    opened: [],
    failWith: undefined,
    disposeFails: false,
    hold() {
      const held = Promise.withResolvers<undefined>()
      gate = held.promise
      return () => {
        held.resolve(undefined)
        gate = undefined
      }
    },
    factory: {
      async open(alias) {
        if (gate !== undefined) await gate
        if (state.failWith !== undefined) throw state.failWith
        const failDispose = state.disposeFails
        const link: FakeLink = {
          alias,
          requests: [],
          disposals: 0,
          request: (method, params) => {
            link.requests.push({ method, params })
            return Promise.resolve({ method, params })
          },
          dispose: () => {
            link.disposals++
            return failDispose ? Promise.reject(new Error('remote cleanup failed')) : Promise.resolve()
          },
        }
        state.opened.push(link)
        return link
      },
    },
  }
  return state
}
