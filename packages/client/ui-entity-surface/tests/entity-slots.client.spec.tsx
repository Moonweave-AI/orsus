// @vitest-environment jsdom
/**
 * Focused DOM tests for EntityChipSlot and EntityEmbedSlot:
 * - EntityChipSlot uses inline viewport-clamped HoverCard (not crushed preview variant)
 * - HoverCard and EmbedCard excerpts render orsus:// refs via non-interactive EntityRichText
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EntitySurfaceContext, type EntitySurfaceHost } from '@moonweaveai/orsus-client-ui-primitives'
import { EntityChipSlot, EntityEmbedSlot, type EntitySurfaceLabels } from '../src/client/EntitySlots.tsx'
import { EntityRegistryService, EntityRouterService } from '../src/client/registry.ts'

const LABELS: EntitySurfaceLabels = {
  deleted: 'Deleted',
  missing: 'Not found',
  clickToPeek: 'Click to preview',
  open: 'Open',
  peek: 'Peek',
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('EntityChipSlot & EntityEmbedSlot', () => {
  it('opens an inline HoverCard with non-interactive EntityRichText excerpt and no raw orsus:// text', () => {
    window.innerWidth = 1024
    const registry = new EntityRegistryService()
    const router = new EntityRouterService(registry)
    registry.register({
      kind: 'task',
      peek: id => ({
        status: 'ready',
        kind: 'task',
        id,
        title: `Task ${id}`,
        badge: id,
        excerpt: 'Follow-up on [Design doc](orsus://doc/D-3) and orsus://goal/G-1',
      }),
    })
    const seenInteractive: (boolean | undefined)[] = []
    const surface: EntitySurfaceHost = {
      renderChip(props) {
        seenInteractive.push(props.interactive)
        return (
          <span
            data-nested-chip={`${props.kind}:${props.id}`}
            data-interactive={props.interactive === false ? 'false' : 'true'}
          >
            {props.label ?? props.id}
          </span>
        )
      },
      renderEmbed: () => null,
      open: () => {},
    }

    render(
      <EntitySurfaceContext.Provider value={surface}>
        <EntityChipSlot
          kind="task"
          id="T-7"
          registry={registry}
          router={router}
          labels={LABELS}
        />
      </EntitySurfaceContext.Provider>,
    )

    const pill = screen.getByRole('button', { name: /Task T-7/ })
    const wrapper = pill.parentElement!
    wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 80, y: 80, width: 64, height: 21 })

    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(250) })

    const hoverFrame = document.querySelector<HTMLElement>('[data-entity-hover]')
    expect(hoverFrame).not.toBeNull()
    expect(hoverFrame?.textContent).not.toContain('orsus://')
    expect(hoverFrame?.querySelector('[data-nested-chip="doc:D-3"]')?.textContent).toBe('Design doc')
    expect(hoverFrame?.querySelector('[data-nested-chip="doc:D-3"]')?.getAttribute('data-interactive')).toBe('false')
    expect(hoverFrame?.querySelector('[data-nested-chip="goal:G-1"]')?.getAttribute('data-interactive')).toBe('false')
    expect(seenInteractive).toEqual([false, false])

    // Inline HoverCard uses the 328px viewport-clamped width instead of subtracting 48px from a 64px pill.
    const portalCard = hoverFrame!.parentElement!
    expect(Number.parseFloat(portalCard.style.width)).toBe(328)
  })

  it('renders EntityEmbedSlot excerpts through non-interactive EntityRichText', () => {
    const registry = new EntityRegistryService()
    const router = new EntityRouterService(registry)
    registry.register({
      kind: 'doc',
      peek: id => ({
        status: 'ready',
        kind: 'doc',
        id,
        title: 'Architecture Spec',
        excerpt: 'See [Tracker](orsus://task/T-99)',
      }),
    })
    const surface: EntitySurfaceHost = {
      renderChip(props) {
        return <span data-embed-chip={`${props.kind}:${props.id}`} data-interactive={String(props.interactive)}>{props.label}</span>
      },
      renderEmbed: () => null,
      open: () => {},
    }

    render(
      <EntitySurfaceContext.Provider value={surface}>
        <EntityEmbedSlot
          kind="doc"
          id="D-1"
          registry={registry}
          router={router}
          labels={LABELS}
        />
      </EntitySurfaceContext.Provider>,
    )

    expect(document.body.textContent).not.toContain('orsus://')
    const chip = document.querySelector('[data-embed-chip="task:T-99"]')
    expect(chip?.textContent).toBe('Tracker')
    expect(chip?.getAttribute('data-interactive')).toBe('false')
  })
})
