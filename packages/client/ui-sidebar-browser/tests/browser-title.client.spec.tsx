// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import { BrowserNavigation } from '../src/client/browser/BrowserNavigation.ts'
import type { DesktopBrowserLeaseId } from '../src/types.ts'
import type { BrowserTitleProps } from '../src/client/view/BrowserTitle.tsx'
import { BrowserTitle } from '../src/client/view/BrowserTitle.tsx'

const TAB = 'tab' as TabId

function props(entry = false): BrowserTitleProps {
  const state = entry
    ? {
      ...BrowserNavigation.empty(),
      entries: [{ kind: 'https' as const, url: 'https://example.test/', title: 'Loaded page' }],
      index: 0,
    }
    : BrowserNavigation.empty()
  return {
    useTabInfo: () => ({ tab: { id: TAB, title: 'Browser' } }),
    useStore: selector => selector({ byTab: { [TAB]: state } }),
    useBrowserState: () => undefined,
    t: (key: string) => key,
    desktop: undefined,
  } as BrowserTitleProps
}

describe('BrowserTitle', () => {
  it('uses the current page title and falls back to the tab title', () => {
    const view = render(<BrowserTitle {...props(true)} />)
    expect(view.getByText('Loaded page')).toBeDefined()
    view.rerender(<BrowserTitle {...props()} />)
    expect(view.getByText('Browser')).toBeDefined()
  })

  it('marks each tab agents may use', () => {
    const lease = 'mine' as DesktopBrowserLeaseId
    const feed = { downloads: [], questions: [], command: undefined, tabs: [{ lease, takenOver: false, agent: undefined }] }
    const view = render(<BrowserTitle {...props()} useBrowserState={(() => ({ frame: { guest: lease } })) as never}
      desktop={{ subscribe: () => () => {}, getSnapshot: () => feed } as never} />)
    expect(view.getByRole('img', { name: 'share.on' })).toBeDefined()
  })
})
