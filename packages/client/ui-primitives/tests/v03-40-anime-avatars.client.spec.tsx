// @vitest-environment jsdom
/** V03 suite for character illustrations and previously saved original faces (`T-AV-POS/NEG-01..05`). */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit } from '../src/index.ts'

const {
  ACTIVITIES,
  ANIME_AVATAR_LICENSE,
  ANIME_AVATAR_ROSTER,
  ANIME_SERIES,
  AgentAvatar,
  AgentAvatarPicker,
  AnimeAvatar,
  Bot,
  botLook,
  encodeAvatarRef,
  getAnimeAvatarById,
  hasSafeAnimeMarkup,
  validateAnimeAvatarDef,
} = kit

const EXPECTED_SERIES_COUNTS: Record<string, number> = {
  clannad: 4,
  'lucky-star': 4,
  'k-on': 5,
  gbc: 5,
  bocchi: 5,
  mygo: 5,
  'ave-mujica': 5,
  makeine: 3,
  oregairu: 4,
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  kit.clearAgentActivity('v03-prio')
  kit.setAgentLook('v03-rename', undefined)
})

describe('V03 40-seat character roster integrity and security', () => {
  it('ships 40 unique seats across 9 series with verified canonical SHA-256 digests and distinct geometry', () => {
    expect(ANIME_AVATAR_LICENSE).toBe('NOASSERTION')
    expect(ANIME_SERIES).toHaveLength(9)
    expect(ANIME_AVATAR_ROSTER).toHaveLength(40)

    const counts: Record<string, number> = {}
    const assetIds = new Set<string>()
    const seatIds = new Set<string>()
    const digests = new Set<string>()
    const geoSignatures = new Set<string>()
    const backHairs = new Set<string>()
    const accessories = new Set<string>()

    for (const seat of ANIME_AVATAR_ROSTER) {
      counts[seat.series] = (counts[seat.series] ?? 0) + 1
      assetIds.add(seat.assetId)
      seatIds.add(seat.seatId)
      digests.add(seat.sha256)
      backHairs.add(seat.layers.backHairPath)
      accessories.add(seat.accessoryId)
      const canonical = JSON.stringify({
        assetId: seat.assetId,
        seatId: seat.seatId,
        series: seat.series,
        nameZh: seat.nameZh,
        palette: seat.palette,
        layers: seat.layers,
      })
      const recomputed = createHash('sha256').update(canonical).digest('hex')
      expect(seat.sha256, seat.assetId).toBe(recomputed)
      geoSignatures.add(JSON.stringify(seat.layers).replace(/#[0-9a-f]{3,8}/gi, '#HEX'))
      expect(validateAnimeAvatarDef(seat), seat.assetId).toBe(true)
    }

    expect(counts).toEqual(EXPECTED_SERIES_COUNTS)
    expect(assetIds.size).toBe(40)
    expect(seatIds.size).toBe(40)
    expect(digests.size).toBe(40)
    expect(geoSignatures.size).toBe(40)
    expect(backHairs.size).toBe(40)
    expect(accessories.size).toBe(40)
  })

  it('matches all rows of the AV01–AV40 selection table, including order, series and original spelling', () => {
    const rows = ANIME_AVATAR_ROSTER.map(seat =>
      [seat.seatId, ANIME_SERIES.find(s => s.key === seat.series)?.labelZh, seat.nameZh].join(' | '))
    expect(rows.join('\n')).toMatchInlineSnapshot(`
      "AV01 | CLANNAD | 古河渚
      AV02 | CLANNAD | 藤林杏
      AV03 | CLANNAD | 一ノ瀬ことみ
      AV04 | CLANNAD | 坂上智代
      AV05 | 幸运星 | 泉こなた
      AV06 | 幸运星 | 柊かがみ
      AV07 | 幸运星 | 柊つかさ
      AV08 | 幸运星 | 高良みゆき
      AV09 | 轻音少女 | 平沢唯
      AV10 | 轻音少女 | 秋山澪
      AV11 | 轻音少女 | 田井中律
      AV12 | 轻音少女 | 琴吹紬
      AV13 | 轻音少女 | 中野梓
      AV14 | 少女乐队的哭泣 | 井芹仁菜
      AV15 | 少女乐队的哭泣 | 河原木桃香
      AV16 | 少女乐队的哭泣 | 安和すばる
      AV17 | 少女乐队的哭泣 | 海老塚智
      AV18 | 少女乐队的哭泣 | ルパ
      AV19 | 孤独摇滚 | 後藤ひとり
      AV20 | 孤独摇滚 | 伊地知虹夏
      AV21 | 孤独摇滚 | 山田リョウ
      AV22 | 孤独摇滚 | 喜多郁代
      AV23 | 孤独摇滚 | 廣井きくり
      AV24 | MyGO!!!!! | 高松燈
      AV25 | MyGO!!!!! | 千早愛音
      AV26 | MyGO!!!!! | 要楽奈
      AV27 | MyGO!!!!! | 長崎そよ
      AV28 | MyGO!!!!! | 椎名立希
      AV29 | Ave Mujica | 豊川祥子
      AV30 | Ave Mujica | 若葉睦
      AV31 | Ave Mujica | 八幡海鈴
      AV32 | Ave Mujica | 祐天寺にゃむ
      AV33 | Ave Mujica | 三角初華
      AV34 | 败犬女主太多了 | 八奈見杏菜
      AV35 | 败犬女主太多了 | 焼塩檸檬
      AV36 | 败犬女主太多了 | 小鞠知花
      AV37 | 我的青春恋爱物语果然有问题 | 雪ノ下雪乃
      AV38 | 我的青春恋爱物语果然有问题 | 由比ヶ浜結衣
      AV39 | 我的青春恋爱物语果然有问题 | 一色いろは
      AV40 | 我的青春恋爱物语果然有问题 | 比企谷小町"
    `)
  })

  it('keeps existing seat assignments and rejects a digest belonging to another seat', () => {
    for (const [index, entry] of ANIME_AVATAR_ROSTER.entries()) {
      const seat = entry.savedOriginal!
      expect(seat.assetId).toBe(entry.assetId)
      expect(seat.kind).toBe('original')
      expect(validateAnimeAvatarDef(seat)).toBe(true)
      expect(botLook('Saved', 'light', `v1:${seat.assetId}:${seat.sha256}`).animeSeat).toBe(seat)
      const canonical = JSON.stringify({ assetId: seat.assetId, seatId: seat.seatId, series: seat.series, layers: seat.layers })
      expect(createHash('sha256').update(canonical).digest('hex')).toBe(seat.sha256)
      expect(seat.previousSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(seat.previousSha256).not.toEqual(seat.sha256)
      const old = `v1:${seat.assetId}:${seat.previousSha256!}:coral`
      const migrated = botLook('Prior name', 'dark', old)
      expect(migrated.animeSeat).toBe(seat)
      expect(migrated.assetRef?.sha256).toBe(seat.sha256)
      expect(migrated.colorId).toBe('coral')
      const other = ANIME_AVATAR_ROSTER[(index + 1) % ANIME_AVATAR_ROSTER.length]!
      expect(botLook('Rename', 'light', old.replace(seat.assetId, other.assetId)).fallback).toBe(true)
    }
  })

  it('keeps every portrait identity while changing its expression, including outside the live renderer budget', () => {
    const view = (activity: (typeof ACTIVITIES)[number]) => (
      <>{ANIME_AVATAR_ROSTER.map(seat =>
        <AgentAvatar key={seat.assetId} agentId={seat.assetId} avatar={seat.assetId} activity={activity} live presence size={32} />,
      )}</>
    )
    const { container, rerender } = render(view('idle'))
    const shapes = (layer: string) => [...container.querySelectorAll('[data-layer="' + layer + '"]')].map(el => el.innerHTML)
    const identities = shapes('bangs')
    const idle = shapes('eyes')
    expect(identities).toHaveLength(40)
    expect(container.querySelectorAll('[data-anime-motion="live"]')).toHaveLength(kit.MAX_HEAVY)
    rerender(view('done'))
    expect(shapes('bangs')).toEqual(identities)
    for (const [i, eyes] of shapes('eyes').entries()) expect(eyes).not.toBe(idle[i])
    expect(container.querySelectorAll('[data-pose="done"]')).toHaveLength(40)
    rerender(view('offline'))
    expect(container.querySelectorAll('[data-anime-motion="still"]')).toHaveLength(40)
    expect(container.querySelector('[data-bot-live]')).toBeNull()
  })

  it('keeps colored irises inside the blink layer and removes them for closed lids', () => {
    const view = (activity: (typeof ACTIVITIES)[number]) =>
      <AnimeAvatar seat={getAnimeAvatarById('av26')!} size={96} theme="light" live activity={activity} />
    const { container, rerender } = render(view('idle'))
    const eyes = container.querySelector('[data-layer="eyes"]')!
    expect(eyes.querySelector('[fill="#b58120"]')).not.toBeNull()
    expect(eyes.querySelector('[fill="#407cc3"]')).not.toBeNull()
    rerender(view('paused'))
    expect(container.querySelector('[fill="#407cc3"], [fill="#b58120"]')).toBeNull()
  })

  it('shows the saved original at rest and changes its expression even when motion is off', () => {
    const seat = ANIME_AVATAR_ROSTER[1]!.savedOriginal!
    const avatar = encodeAvatarRef({ version: 1, assetId: seat.assetId, sha256: seat.sha256 })
    const { container, rerender } = render(<AgentAvatar agentId="face" avatar={avatar} size={32} live />)
    const svg = container.querySelector('svg[data-anime-seat]')!
    expect(svg.getAttribute('data-anime-motion')).toBe('live')
    expect(svg.getAttribute('width')).toBe('32')
    const eyes = svg.querySelector('[data-layer="eyes"]')!.innerHTML
    const mouth = svg.querySelector('[data-layer="mouth"]')!.getAttribute('d')
    rerender(<AgentAvatar agentId="face" avatar={avatar} size={32} activity="done" live={false} />)
    const still = container.querySelector('svg[data-anime-seat]')!
    expect(still.getAttribute('data-anime-motion')).toBe('still')
    expect(still.querySelector('[data-layer="eyes"]')!.innerHTML).not.toBe(eyes)
    expect(still.querySelector('[data-layer="mouth"]')!.getAttribute('d')).not.toBe(mouth)
  })

  it('moves vertically in the displayed column and wraps within a short final row', () => {
    render(<AgentAvatarPicker name="Sora" value="av01" onChange={vi.fn()} />)
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-anime-option]')]
    for (const [index, button] of buttons.entries()) {
      Object.defineProperty(button, 'offsetTop', { value: Math.floor(index / 6) * 52 })
    }
    fireEvent.keyDown(buttons[2]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(buttons[8])
    fireEvent.keyDown(buttons[5]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(buttons[35])
    fireEvent.keyDown(buttons[35]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(buttons[5])
  })

  it('distinguishes character rights from the MIT license for original artwork and rejects unsafe SVG markup or remote URLs (T-AV-NEG-02)', () => {
    const license = readFileSync(join(process.cwd(), 'packages/client/ui-primitives/src/avatar/AVATAR-LICENSE.md'), 'utf8')
    expect(license).toContain('MIT License')
    expect(license).toContain('Moonweave AI')
    expect(license).toContain('No license for those characters is asserted')
    const rawJson = readFileSync(join(process.cwd(), 'packages/client/ui-primitives/src/avatar/anime-roster-40.json'), 'utf8')
    expect(/<script|<foreignObject|onclick=|onload=|onerror=|javascript:|https?:|data:/i.test(rawJson)).toBe(false)

    for (const bad of [
      '<script>alert(1)</script>',
      '<foreignObject/>',
      'onclick="evil()"',
      'https://cdn.example/avatar.svg',
      'http://evil.example/a',
      'javascript:alert(1)',
      'data:image/svg+xml;base64,AAAA',
    ]) {
      expect(hasSafeAnimeMarkup(bad), bad).toBe(false)
    }

    const base = ANIME_AVATAR_ROSTER[0]!
    const poisoned = {
      ...base,
      layers: { ...base.layers, backdrop: [{ tag: 'script', d: 'M0 0' }] },
    }
    expect(validateAnimeAvatarDef(poisoned)).toBe(false)
    const { container } = render(<AnimeAvatar seat={poisoned} size={32} theme="light" />)
    expect(container.querySelector('[data-anime-fallback="true"]')).not.toBeNull()
    expect(container.querySelector('script')).toBeNull()
  })

  it('degrades mismatched digests to static fallback while resolving valid v1 and bare ids (T-AV-NEG-03)', () => {
    const seat = getAnimeAvatarById('av07')!
    const validRef = encodeAvatarRef({ version: 1, assetId: seat.assetId, sha256: seat.sha256, fallbackTint: 'lavender' })
    const resolved = botLook('Any Name', 'dark', validRef)
    expect(resolved.fallback).toBe(false)
    expect(resolved.animeSeat?.assetId).toBe('av07')
    expect(resolved.colorId).toBe('lavender')

    const renamed = botLook('Totally Different Name', 'dark', validRef)
    expect(renamed.animeSeat?.assetId).toBe(resolved.animeSeat?.assetId)
    expect(renamed.color).toBe(resolved.color)

    const bare = botLook('Any Name', 'light', 'av07')
    expect(bare.fallback).toBe(false)
    expect(bare.animeSeat?.assetId).toBe('av07')

    const badDigest = encodeAvatarRef({ version: 1, assetId: seat.assetId, sha256: 'f'.repeat(64) })
    const degraded = botLook('Any Name', 'light', badDigest)
    expect(degraded.fallback).toBe(true)
    expect(degraded.animeSeat).toBeUndefined()
    expect(degraded.shapeId).toBe('orb')
    expect(degraded.colorId).toBe('slate')
    const { container } = render(<Bot name="Any Name" avatar={badDigest} size={32} live />)
    expect(container.querySelector('[data-bot-fallback="true"]')).not.toBeNull()
    expect(container.querySelector('[data-bot-live="true"]')).toBeNull()
  })
})

describe('V03 12-state rendering, DOM ID isolation, matrix, and motion pauses', () => {
  it('renders all 12 activity states distinctly and forces still frame on offline (T-AV-POS-03)', () => {
    const seat = ANIME_AVATAR_ROSTER[0]!.savedOriginal!
    const poseTags = new Set<string>()
    for (const act of ACTIVITIES) {
      const { container, unmount } = render(<AnimeAvatar seat={seat} size={48} theme="dark" activity={act} live />)
      const svg = container.querySelector('svg')!
      expect(svg.getAttribute('data-anime-activity')).toBe(act)
      expect(svg.getAttribute('data-anime-motion')).toBe(act === 'offline' ? 'still' : 'live')
      const pose = svg.querySelector('[data-pose]')?.getAttribute('data-pose') ?? 'none'
      poseTags.add(pose)
      unmount()
    }
    expect(poseTags.size).toBe(12)
  })

  it('keeps 0 duplicate SVG DOM ids across 40 simultaneous mounts and valid url(#...) targets', () => {
    const { container } = render(
      <div>
        {ANIME_AVATAR_ROSTER.map(seat => (
          <AnimeAvatar key={seat.assetId} seat={seat.savedOriginal!} size={32} theme="light" live={false} />
        ))}
      </div>,
    )
    const ids = [...container.querySelectorAll('[id]')].map(el => el.getAttribute('id')!)
    expect(ids.length).toBeGreaterThanOrEqual(40 * 4)
    expect(new Set(ids).size).toBe(ids.length)
    for (const node of container.querySelectorAll('[clip-path], [fill^="url(#"]')) {
      for (const attr of ['clip-path', 'fill'] as const) {
        const val = node.getAttribute(attr)
        const match = val === null ? null : /^url\(#([^)]+)\)$/.exec(val)
        if (match?.[1] !== undefined) {
          expect(container.querySelector(`[id="${match[1]}"]`), match[1]).not.toBeNull()
        }
      }
    }
  })

  it('renders 40 seats cleanly across 16..96px x 1x..3x DPR x light/dark x reduced-motion (T-AV-POS-05)', () => {
    const origDpr = window.devicePixelRatio
    const sizes = [16, 20, 24, 32, 48, 64, 96] as const
    const dprs = [1, 2, 3] as const
    try {
      for (const theme of ['light', 'dark'] as const) {
        for (const dpr of dprs) {
          Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr })
          for (const size of sizes) {
            const t0 = performance.now()
            const { container, unmount } = render(
              <div>
                {ANIME_AVATAR_ROSTER.map(seat => (
                  <AnimeAvatar key={seat.assetId} seat={seat} size={size} theme={theme} live={false} still />
                ))}
              </div>,
            )
            expect(performance.now() - t0).toBeLessThan(2000)
            const svgs = container.querySelectorAll('svg[data-anime-seat]')
            expect(svgs).toHaveLength(40)
            expect(container.querySelectorAll('[data-anime-motion="live"]')).toHaveLength(0)
            unmount()
          }
        }
      }
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: origDpr })
    }
  }, 30_000)

  it('pauses live anime avatar on dynamic prefers-reduced-motion change and honors approval priority guard (T-AV-NEG-01)', () => {
    let reducedMatches = false
    const listeners = new Set<() => void>()
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      get matches() { return reducedMatches },
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: (_e: string, cb: () => void) => { listeners.add(cb) },
      removeEventListener: (_e: string, cb: () => void) => { listeners.delete(cb) },
    })))
    const seat = ANIME_AVATAR_ROSTER[2]!
    const ref = encodeAvatarRef({ version: 1, assetId: seat.assetId, sha256: seat.sha256, fallbackTint: 'indigo' })
    kit.emitAgentEvent('v03-prio', 'approval-asked')
    kit.emitAgentEvent('v03-prio', 'token')
    kit.emitAgentEvent('v03-prio', 'tool-start')
    const { container } = render(<AgentAvatar agentId="v03-prio" name="Kotone" avatar={ref} size={48} live />)
    expect(container.querySelector('[data-anime-activity="approval"]')).not.toBeNull()
    expect(container.querySelector('[data-anime-motion="live"]')).not.toBeNull()
    act(() => {
      reducedMatches = true
      listeners.forEach((cb) => { cb() })
    })
    expect(container.querySelector('[data-anime-motion="still"]')).not.toBeNull()
    expect(container.querySelector('[data-bot-live="true"]')).toBeNull()
  })
})

describe('V03 AgentAvatarPicker 40-seat UX', () => {
  it('resolves localized names and persists the chosen character without matching a saved original', () => {
    const onChange = vi.fn()
    const seat = getAnimeAvatarById('av19')!
    const original = seat.savedOriginal!
    const oldValue = encodeAvatarRef({ version: 1, assetId: seat.assetId, sha256: original.sha256 })
    const { container, rerender } = render(<AgentAvatarPicker name="Agent" value={oldValue} onChange={onChange} />)
    expect(container.querySelector('[data-anime-option][aria-checked="true"]')).toBeNull()
    const search = screen.getByRole('searchbox', { name: 'Search series, name, ID, or trait…' })
    for (const query of ['後藤ひとり', '后藤一里', '波奇', 'Hitori', 'AV19']) {
      fireEvent.change(search, { target: { value: query } })
      expect(container.querySelector('[data-anime-option]')?.textContent).toBe('後藤ひとり')
    }
    fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }))
    const value = onChange.mock.calls[0]![0] as string
    expect(botLook('Reopened', 'dark', value).animeSeat).toBe(seat)
    rerender(<AgentAvatarPicker name="Agent" value={value} onChange={onChange} />)
    expect(container.querySelector('[aria-checked="true"][data-seat-id="AV19"]')).not.toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Shuffle' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'State preview' }))
    const toggle = screen.getByRole('button', { name: 'Live motion' })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(container.querySelector('[data-state-option="reading"]')!)
    expect(container.querySelector('[data-anime-avatar="av19"] [data-pose="reading"]')).not.toBeNull()
    expect(container.querySelector('[data-anime-option="av19"] [data-anime-motion="live"]')).not.toBeNull()
    fireEvent.click(toggle)
    expect(container.querySelector('[data-anime-motion="live"]')).toBeNull()
    expect(container.querySelector('[data-anime-avatar="av19"] [data-pose="reading"]')).not.toBeNull()
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('says so when no character matches the search, and draws smaller characters in a compact picker', () => {
    const picker = (compact: boolean) => <AgentAvatarPicker name="Kyou" value="" onChange={vi.fn()} compact={compact} />
    const view = render(picker(true))
    fireEvent.click(screen.getByRole('tab', { name: 'Anime (40)' }))
    const width = () => Number(within(screen.getByRole('radiogroup', { name: 'Anime characters' })).getAllByRole('radio')[0]!
      .querySelector('svg')!.getAttribute('width'))
    expect(width()).toBe(46)
    view.rerender(picker(false))
    expect(width()).toBe(54)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search series, name, ID, or trait…' }), { target: { value: 'nobody like this' } })
    expect(screen.queryByRole('radiogroup', { name: 'Anime characters' })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('No matching avatars')
  })

  it('supports 9 series filter chips, search with Escape clear, roving keyboard nav, digest emission, tint, shuffle, and reset', () => {
    const onChange = vi.fn()
    const onParentEscape = vi.fn()
    const { rerender } = render(
      <div onKeyDown={(event) => { if (event.key === 'Escape') onParentEscape() }}>
        <AgentAvatarPicker name="Kyou" value="" onChange={onChange} />
      </div>,
    )

    fireEvent.click(screen.getByRole('tab', { name: 'Anime (40)' }))
    const roster = screen.getByRole('radiogroup', { name: 'Anime characters' })
    expect(within(roster).getAllByRole('radio')).toHaveLength(40)
    const seriesGroup = screen.getByRole('group', { name: 'Series filter' })
    expect(within(seriesGroup).getAllByRole('button')).toHaveLength(10)

    // Filter to one series (MyGO!!!!! = 5 seats)
    fireEvent.click(within(seriesGroup).getByRole('button', { name: 'MyGO!!!!! 5' }))
    expect(within(roster).getAllByRole('radio')).toHaveLength(5)
    fireEvent.click(within(seriesGroup).getByRole('button', { name: 'All 40' }))
    expect(within(roster).getAllByRole('radio')).toHaveLength(40)

    // Search by trait and clear on Escape without bubbling to dialog
    const search = screen.getByRole('searchbox', { name: 'Search series, name, ID, or trait…' })
    fireEvent.change(search, { target: { value: 'glasses' } })
    expect(within(roster).getAllByRole('radio')).toHaveLength(1)
    fireEvent.keyDown(search, { key: 'Escape' })
    expect((search as HTMLInputElement).value).toBe('')
    expect(onParentEscape).not.toHaveBeenCalled()
    expect(within(roster).getAllByRole('radio')).toHaveLength(40)

    // Keyboard navigation emits v1 ref with exact SHA-256 digest
    const seat0 = within(roster).getAllByRole('radio')[0]!
    seat0.focus()
    fireEvent.keyDown(seat0, { key: 'ArrowRight' })
    const av02 = getAnimeAvatarById('av02')!
    expect(onChange).toHaveBeenLastCalledWith(
      encodeAvatarRef({ version: 1, assetId: 'av02', sha256: av02.sha256, fallbackTint: 'violet' }),
    )

    // A selected ref reopens on Anime with its license row carrying the digest; tint re-encodes with the chosen color
    const av02Ref = encodeAvatarRef({ version: 1, assetId: 'av02', sha256: av02.sha256, fallbackTint: 'violet' })
    rerender(
      <div onKeyDown={(event) => { if (event.key === 'Escape') onParentEscape() }}>
        <AgentAvatarPicker name="Kyou" value={av02Ref} onChange={onChange} />
      </div>,
    )
    expect(document.querySelector('[data-anime-avatar="av02"] [data-anime-motion="live"]')).not.toBeNull()
    expect(screen.queryByText('Orsus Original · MIT')).toBeNull()
    expect(document.querySelector(`[data-avatar-sha256="${av02.sha256}"]`)).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Coral' }))
    expect(onChange).toHaveBeenLastCalledWith(
      encodeAvatarRef({ version: 1, assetId: 'av02', sha256: av02.sha256, fallbackTint: 'coral' }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }))
    expect(onChange.mock.calls.at(-1)?.[0]).toMatch(/^v1:av\d{2}:[0-9a-f]{64}:/)

    fireEvent.click(screen.getByRole('button', { name: 'Auto' }))
    expect(onChange).toHaveBeenLastCalledWith('')
  })
})
