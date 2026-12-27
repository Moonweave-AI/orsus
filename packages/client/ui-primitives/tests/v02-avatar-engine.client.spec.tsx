// @vitest-environment jsdom
/** V02 regression suite covering R01 unified avatar engine, priority guards, motion pauses, SHA-256 refs, and safe SVG rendering. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Avatar, initialsOf, kit } from '../src/index.ts'
import { Bot, renderSafeDeclarativeSvg } from '../src/avatar/Bot.tsx'
import { drawingOf } from './drawing.client.ts'

const DIGEST = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  kit.clearAgentActivity('prio-1')
  kit.clearAgentActivity('timer-1')
  kit.clearAgentActivity('rm-1')
  kit.clearAgentActivity('io-1')
  kit.clearAgentActivity('vis-1')
})

describe('V02 unified avatar identity and persistence refs', () => {
  it('unifies ds and kit CJK initials and deterministic hues', () => {
    expect(initialsOf('张明远')).toBe('张')
    expect(kit.initials('张明远')).toBe('张')
    expect(initialsOf('Ada Lovelace')).toBe('AL')
    expect(kit.hueAngleOf('resident-1')).toBe(kit.hueAngleOf('resident-1'))
  })

  it.each([['林小雨', '林'], ['Ada Lovelace', 'AL']])('draws %s with %s in the hue of the name', (name, letters) => {
    render(<Avatar kind="human" name={name} />)
    const person = screen.getByRole('img', { name })
    expect(person.textContent).toBe(letters)
    expect(person.style.getPropertyValue('--dsw-av-hue')).toBe(String(kit.hueAngleOf(name)))
  })

  it('keeps face shape and color identical across renames when seedId or v1 asset ref is set', () => {
    const first = kit.botLook('Alpha Name', 'dark', undefined, 'res-stable-1')
    const renamed = kit.botLook('Completely Different Name', 'dark', undefined, 'res-stable-1')
    expect(renamed.shapeId).toBe(first.shapeId)
    expect(renamed.color).toBe(first.color)

    const ref = kit.encodeAvatarRef({ version: 1, assetId: 'custom_pack-01', sha256: DIGEST, fallbackTint: 'emerald' })
    expect(ref.length).toBeGreaterThan(32)
    expect(kit.isValidAvatarDigest(DIGEST)).toBe(true)
    expect(kit.isValidAvatarDigest('deadbeef')).toBe(false)
    expect(kit.parseAvatarRef(ref)).toEqual({
      version: 1,
      assetId: 'custom_pack-01',
      sha256: DIGEST,
      fallbackTint: 'emerald',
    })
    const refA = kit.botLook('Name A', 'dark', ref)
    const refB = kit.botLook('Name B', 'dark', ref)
    expect(refB.shapeId).toBe(refA.shapeId)
    expect(refB.color).toBe(refA.color)
    expect(refA.fallback).toBe(false)
    expect(kit.botLook('Name A', 'dark', kit.encodeAvatarRef({ version: 1, assetId: 'custom_pack-01', sha256: DIGEST_B })).fallback).toBe(false)
  })

  it('rejects malformed, truncated, or traversal v1 refs and degrades to a static fallback silhouette', () => {
    for (const bad of [
      `v1:../evil:${DIGEST}`,
      `v1:pack/sub:${DIGEST}`,
      'v1:pack:not-a-sha256',
      `v1:pack:${DIGEST.slice(0, 32)}`,
      `v1:pack:${DIGEST}:unknown-tint`,
      'v1:only-two',
    ]) {
      expect(kit.parseAvatarRef(bad), bad).toBeUndefined()
      const look = kit.botLook('Agent', 'light', bad)
      expect(look.fallback, bad).toBe(true)
      expect(look.shapeId).toBe('orb')
      expect(look.colorId).toBe('slate')
    }
    const { container } = render(<kit.Bot name="Agent" avatar="v1:pack:bad" size={32} live />)
    expect(container.querySelector('[data-bot-fallback="true"]')).not.toBeNull()
    expect(container.querySelector('[data-bot-live="true"]')).toBeNull()
  })

  it('migrates legacy short avatar specs onto stable resident-seeded records', () => {
    expect(kit.migrateLegacyAvatarSpec('crown:coral', 'res-1')).toEqual({ shapeId: 'crown', colorId: 'coral' })
    expect(kit.migrateLegacyAvatarSpec('visor', 'res-1')?.shapeId).toBe('visor')
    expect(kit.migrateLegacyAvatarSpec(':sky', 'res-1')?.colorId).toBe('sky')
    expect(kit.migrateLegacyAvatarSpec('#112233', 'res-1')?.hexColor).toBe('#112233')
    expect(kit.migrateLegacyAvatarSpec('   ', 'res-1')).toBeUndefined()
  })
})

describe('V02 12-state priority guard, timer cleanup, and motion pauses', () => {
  it('prevents token, tool-start, handoff, and done from overwriting approval, blocked, paused, or offline', () => {
    const id = 'prio-1'
    let snap: kit.Activity = 'idle'
    function Probe() {
      snap = kit.useAgentActivity(id).activity
      return null
    }
    render(<Probe />)

    act(() => { kit.emitAgentEvent(id, 'approval-asked') })
    expect(snap).toBe('approval')
    for (const ignored of ['token', 'tool-start', 'tool-end', 'handoff', 'done', 'mention', 'pause', 'resume'] as const) {
      act(() => { kit.emitAgentEvent(id, ignored) })
      expect(snap, `approval must ignore ${ignored}`).toBe('approval')
    }
    act(() => { kit.emitAgentEvent(id, 'approval-answered') })
    expect(snap).toBe('thinking')

    act(() => { kit.emitAgentEvent(id, 'error') })
    expect(snap).toBe('blocked')
    for (const ignored of ['token', 'tool-start', 'handoff', 'done', 'pause'] as const) {
      act(() => { kit.emitAgentEvent(id, ignored) })
      expect(snap, `blocked must ignore ${ignored}`).toBe('blocked')
    }
    act(() => { kit.emitAgentEvent(id, 'resume') })
    expect(snap).toBe('idle')

    act(() => { kit.emitAgentEvent(id, 'pause') })
    act(() => { kit.emitAgentEvent(id, 'token') })
    expect(snap).toBe('paused')

    act(() => { kit.emitAgentEvent(id, 'offline') })
    act(() => { kit.emitAgentEvent(id, 'tool-start') })
    expect(snap).toBe('offline')
    act(() => { kit.emitAgentEvent(id, 'online') })
    expect(snap).toBe('idle')
  })

  it('cancels pending settle timers on clearAgentActivity', () => {
    vi.useFakeTimers()
    const id = 'timer-1'
    let snap: kit.Activity = 'idle'
    function Probe() {
      snap = kit.useAgentActivity(id).activity
      return null
    }
    render(<Probe />)
    act(() => { kit.emitAgentEvent(id, 'done') })
    expect(snap).toBe('done')
    act(() => { kit.clearAgentActivity(id) })
    expect(snap).toBe('idle')
    act(() => { vi.advanceTimersByTime(10000) })
    expect(snap).toBe('idle')
  })

  it('rests the face of a waiting or idle agent where a dense page asks, and keeps the presence dot pulsing', () => {
    kit.setAgentActivity('rest-1', 'approval')
    const { container, rerender } = render(<kit.PersonAvatar kind="agent" id="rest-1" name="Nova" presence live holdsAtRest size={28} />)
    expect(container.querySelector('[data-bot-live]')).toBeNull()
    expect(container.querySelector('[data-ring="slow"]')).not.toBeNull()

    // Work moves the face again.
    act(() => { kit.setAgentActivity('rest-1', 'thinking') })
    expect(container.querySelector('[data-bot-live="true"]')).not.toBeNull()
    act(() => { kit.setAgentActivity('rest-1', 'idle') })
    expect(container.querySelector('[data-bot-live]')).toBeNull()

    // A focused surface does not ask, so a waiting face keeps moving there.
    act(() => { kit.setAgentActivity('rest-1', 'approval') })
    rerender(<kit.PersonAvatar kind="agent" id="rest-1" name="Nova" presence live size={28} />)
    expect(container.querySelector('[data-bot-live="true"]')).not.toBeNull()
  })

  it('defaults dense-list avatars to static frames and pauses live avatars on reduced-motion, offscreen, and hidden tab', () => {
    const { container: dense } = render(<Avatar kind="agent" agentId="dense-1" name="Atlas" size={32} />)
    expect(dense.querySelector('[data-bot-live="true"]')).toBeNull()

    let reducedMatches = false
    const mqListeners = new Set<() => void>()
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      get matches() { return reducedMatches },
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: (_event: string, cb: () => void) => { mqListeners.add(cb) },
      removeEventListener: (_event: string, cb: () => void) => { mqListeners.delete(cb) },
    })))

    const ioCallbacks: ((entries: { isIntersecting: boolean }[]) => void)[] = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) { ioCallbacks.push(cb) }
      observe() {}
      disconnect() {}
    })

    kit.setAgentActivity('rm-1', 'thinking')
    const { container } = render(<kit.AgentAvatar agentId="rm-1" name="Nova" live size={32} />)
    expect(container.querySelector('[data-bot-live="true"]')).not.toBeNull()

    // Live prefers-reduced-motion toggle pauses renderer
    act(() => {
      reducedMatches = true
      mqListeners.forEach((cb) => { cb() })
    })
    expect(container.querySelector('[data-bot-live="true"]')).toBeNull()

    act(() => {
      reducedMatches = false
      mqListeners.forEach((cb) => { cb() })
    })
    expect(container.querySelector('[data-bot-live="true"]')).not.toBeNull()

    // Offscreen IntersectionObserver pauses renderer
    act(() => { ioCallbacks.forEach((cb) => { cb([{ isIntersecting: false }]) }) })
    expect(container.querySelector('[data-bot-live="true"]')).toBeNull()
    act(() => { ioCallbacks.forEach((cb) => { cb([{ isIntersecting: true }]) }) })
    expect(container.querySelector('[data-bot-live="true"]')).not.toBeNull()

    // Hidden tab pauses renderer
    const origVis = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(container.querySelector('[data-bot-live="true"]')).toBeNull()
    if (origVis !== undefined) Object.defineProperty(document, 'visibilityState', origVis)
    else Reflect.deleteProperty(document, 'visibilityState')
    vi.unstubAllGlobals()
  })
})

describe('V02 safe declarative SVG rendering', () => {
  it('contains zero dangerouslySetInnerHTML in Bot.tsx and strips scripts, handlers, foreignObject, and remote links', () => {
    const botSrc = readFileSync(resolve('packages/client/ui-primitives/src/avatar/Bot.tsx'), 'utf8')
    expect(botSrc).not.toContain('dangerouslySetInnerHTML')

    const malicious = [
      '<svg viewBox="0 0 100 100">',
      '<script>alert(1)</script>',
      '<foreignObject><div>xss</div></foreignObject>',
      '<circle cx="50" cy="50" r="30" fill="#123456" onclick="alert(1)" href="https://evil.example/a" style="background:url(https://evil.example)" />',
      '<path d="M0 0" stroke="url(https://evil.example/x)" />',
      '</svg>',
    ].join('')
    const { container } = render(renderSafeDeclarativeSvg(malicious, '#646b78', 32))
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('foreignObject')).toBeNull()
    const circle = container.querySelector('circle')
    expect(circle).not.toBeNull()
    expect(circle?.getAttribute('onclick')).toBeNull()
    expect(circle?.getAttribute('href')).toBeNull()
    expect(circle?.getAttribute('style')).toBeNull()
    expect(container.querySelector('path')?.getAttribute('stroke')).toBeNull()
  })

  it('preserves local <use href="#id"> links, scopes ids uniquely per Bot instance, and strips remote <use> links', () => {
    const withRemoteUse = [
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100">',
      '<defs><path id="p1" d="M10 10h20v20z" /></defs>',
      '<use href="#p1" />',
      '<use href="https://evil.example/a#p1" />',
      '<use xlink:href="javascript:alert(1)" />',
      '</svg>',
    ].join('')
    const { container: safe } = render(renderSafeDeclarativeSvg(withRemoteUse, '#646b78', 32, 'inst1'))
    const uses = safe.querySelectorAll('use')
    expect(uses).toHaveLength(3)
    expect(safe.querySelector('path')?.getAttribute('id')).toBe('inst1-p1')
    expect(uses[0]?.getAttribute('href')).toBe('#inst1-p1')
    expect(uses[1]?.getAttribute('href')).toBeNull()
    expect(uses[2]?.getAttribute('href')).toBeNull()
    expect(uses[2]?.getAttribute('xlink:href')).toBeNull()

    const { container: duo } = render(
      <div>
        <Bot name="Atlas" size={16} live={false} />
        <Bot name="Atlas" size={26} live={false} />
      </div>,
    )
    // Each resting face is an image of its own, so its ids cannot meet those of another face or of the page.
    expect(duo.querySelectorAll('[id]')).toHaveLength(0)
    const faces = [...duo.querySelectorAll('img')].map(drawingOf)
    expect(faces).toHaveLength(2)
    for (const face of faces) {
      const ids = [...face.querySelectorAll('[id]')].map(el => el.getAttribute('id'))
      expect(ids.length).toBeGreaterThan(0)
      expect(new Set(ids).size).toBe(ids.length)
      const uses = [...face.querySelectorAll('use')]
      expect(uses.length).toBeGreaterThan(0)
      for (const node of uses) {
        const ref = node.getAttribute('href')
        expect(ref?.startsWith('#')).toBe(true)
        expect(face.querySelector(`[id="${ref!.slice(1)}"]`)).not.toBeNull()
      }
    }
  })
})
