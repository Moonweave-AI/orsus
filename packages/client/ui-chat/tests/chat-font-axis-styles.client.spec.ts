/**
 * The chat flow's font-size-axis adoption as CSS text. jsdom has no layout,
 * so these read the declarations that make think text, compaction rows, the
 * message clock, and the icon-action buttons follow the Settings font-size
 * preference through --dsw-content-font-size / --dsw-content-font-delta.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/client/chat/${name}`, import.meta.url)), 'utf8')

function declarationsFrom(source: string, selector: string): string[] {
  const declarationText = source.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const rule = new RegExp(`(?:^|[{}])\\s*${selector.replace(/[.[\]():*+^$\\]/g, '\\$&')}\\s*\\{([^{}]*)\\}`).exec(declarationText)
  if (rule === null) throw new Error(`no \`${selector}\` rule`)
  return (rule[1] ?? '').split(';').map(part => part.trim()).filter(Boolean)
}

describe('chat flow font-size axis', () => {
  it('think text reads one step under the secondary tier', () => {
    const css = read('ReasoningRow.module.css')
    expect(declarationsFrom(css, '.summary')).toEqual(expect.arrayContaining([
      'font-size: calc(var(--dsw-content-font-size-secondary) - 1px)',
      'line-height: calc(18px + var(--dsw-content-font-delta))',
      'white-space: nowrap',
    ]))
    expect(declarationsFrom(css, '.summaryText')).toEqual(expect.arrayContaining([
      'overflow: hidden',
      'text-overflow: ellipsis',
    ]))
  })

  it('command and context summaries read the secondary tier on the shared row line', () => {
    expect(declarationsFrom(read('GenericCommandCard.module.css'), '.summary')).toEqual(expect.arrayContaining([
      'font-size: var(--dsw-content-font-size-secondary)',
      'line-height: calc(24px + var(--dsw-content-font-delta))',
    ]))
    const context = read('ContextInjectionRow.module.css')
    for (const selector of ['.source', '.summary']) {
      expect(declarationsFrom(context, selector)).toEqual(expect.arrayContaining([
        'font-size: var(--dsw-content-font-size-secondary)',
        'line-height: calc(24px + var(--dsw-content-font-delta))',
      ]))
    }
  })

  it('defines the axis variables the rows read without a fallback', () => {
    const theme = readFileSync(
      fileURLToPath(new URL('../../ui-theme/src/styles/gradient-shadow-text.css', import.meta.url)),
      'utf8',
    )
    for (const name of ['font-delta', 'font-size-secondary', 'font-delta-secondary']) {
      expect(theme).toMatch(new RegExp(`--dsw-content-${name}:`))
    }
  })

  it('the message clock and action glyphs scale with the text they serve', () => {
    const actions = read('MessageIconActions.module.css')
    // The user clock, the assistant tail clock, and the usage trigger share the secondary tier.
    expect(declarationsFrom(actions, '.timeStart')).toEqual(expect.arrayContaining([
      'font-size: var(--dsw-content-font-size-secondary)',
    ]))
    expect(declarationsFrom(actions, '.timeEnd')).toEqual(expect.arrayContaining([
      'font-size: var(--dsw-content-font-size-secondary)',
    ]))
    expect(declarationsFrom(actions, '.actions .action svg')).toEqual(expect.arrayContaining([
      'width: calc(15px + var(--dsw-content-font-delta))',
      'height: calc(15px + var(--dsw-content-font-delta))',
    ]))
  })

  it('compaction rows follow the axis like the disclosure rows they mirror', () => {
    const css = read('MessageItem.module.css')
    for (const selector of ['.compactionTitle', '.compactionSummary', '.compactionBody']) {
      expect(declarationsFrom(css, selector)).toEqual(expect.arrayContaining([
        'font-size: var(--dsw-content-font-size-secondary)',
        'line-height: calc(24px + var(--dsw-content-font-delta))',
      ]))
    }
    expect(declarationsFrom(css, '.compactionLeading svg')).toEqual(expect.arrayContaining([
      'width: calc(14px + var(--dsw-content-font-delta))',
      'height: calc(14px + var(--dsw-content-font-delta))',
    ]))
  })

  it('expanded bodies indent by 22px + delta so content stays under the shifted title start', () => {
    // The DisclosureRow title starts at leading (16 + delta) + gap 6; a fixed
    // 22px indent would misalign at every non-default size.
    const indent = 'calc(22px + var(--dsw-content-font-delta))'
    // The reasoning title carries no icon, so its body stays flush with the title.
    expect(declarationsFrom(read('ReasoningRow.module.css'), '.thinkBody'))
      .toEqual(expect.arrayContaining(['padding: 4px 0']))
    expect(declarationsFrom(read('MessageItem.module.css'), '.compactionBody'))
      .toEqual(expect.arrayContaining([`padding: 4px 0 4px ${indent}`]))
    expect(declarationsFrom(read('ContextInjectionRow.module.css'), '.body'))
      .toEqual(expect.arrayContaining([`margin: 4px 0 0 ${indent}`]))
  })

  it('the usage-details trigger reads the secondary tier like its clock label', () => {
    const css = read('TurnUsagePanel.module.css')
    expect(declarationsFrom(css, '.trigger')).toEqual(expect.arrayContaining([
      'font-size: var(--dsw-content-font-size-secondary)',
      'line-height: calc(24px + var(--dsw-content-font-delta))',
    ]))
  })

  it('the usage pill sizes its glyph and hit height like the sibling action buttons', () => {
    // The pill sits in the icon row right of the branch action; its data glyph
    // and 28px hit height follow the same delta rule as `.action` so the row
    // stays one height at every font size.
    const css = read('TurnUsagePanel.module.css')
    expect(declarationsFrom(css, '.trigger')).toEqual(expect.arrayContaining([
      'height: calc(28px + var(--dsw-content-font-delta))',
      'white-space: nowrap',
      'min-width: 0',
    ]))
    expect(declarationsFrom(css, '.trigger svg')).toEqual(expect.arrayContaining([
      'width: calc(15px + var(--dsw-content-font-delta))',
      'height: calc(15px + var(--dsw-content-font-delta))',
    ]))
    // A narrow column trims the pill label to an ellipsis instead of letting
    // it overflow or widen the chat column.
    expect(declarationsFrom(css, '.label')).toEqual(expect.arrayContaining([
      'min-width: 0',
      'overflow: hidden',
      'text-overflow: ellipsis',
    ]))
  })

  it('narrow viewports collapse the stat pills to the action-button circle', () => {
    // Below 480px the label hides and the pill takes the sibling `.action`
    // geometry (28px width, 6px padding, centered glyph); the -6px
    // label-padding rebate between adjacent pills resets so the icon pair
    // keeps the row's plain 8px rhythm instead of overlapping.
    const css = read('TurnUsagePanel.module.css')
    const narrow = /@media \(max-width: 480px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    expect(narrow).toMatch(/\.trigger \{[^}]*justify-content: center/)
    expect(narrow).toMatch(/\.trigger \{[^}]*width: calc\(28px \+ var\(--dsw-content-font-delta\)\)/)
    expect(narrow).toMatch(/\.trigger \{[^}]*padding: 6px/)
    expect(narrow).toMatch(/\.trigger \.label \{[^}]*display: none/)
    expect(narrow).toMatch(/\.root \+ \.root \{[^}]*margin-left: 0/)
  })

  it('turn tails hide the whole actions row until hover or focus', () => {
    // The gate lives under @media (hover: hover), so no-hover devices keep the row visible.
    const css = read('MessageIconActions.module.css')
    expect(css).toContain("[data-actions-reveal='hover'] .actions,")
    expect(css).toMatch(/\) \.actions \{\s*opacity: 0/)
    expect(css).toContain("[data-actions-reveal='hover']:hover .actions,")
    expect(css).toContain("[data-actions-reveal='hover']:focus-within .actions,")
    expect(css).toMatch(/\):focus-within \.actions \{\s*opacity: 1/)
    expect(css).not.toContain("[data-actions-reveal='always']")
  })

  it('hides every user-authored row actions until hover or focus', () => {
    const css = read('MessageIconActions.module.css')
    const userKinds = ":is([data-chat-flow-kind='user'], [data-chat-flow-kind='steering'])"
    expect(css).toContain(`${userKinds} .actions {\n    opacity: 0`)
    expect(css).toContain(`${userKinds}:hover .actions`)
    expect(css).toContain(`${userKinds}:focus-within .actions {\n    opacity: 1`)
    expect(css).not.toContain(':has(')
  })

  it('keeps empty outer Seats in flow without adding height or sibling gaps', () => {
    const css = read('ChatView.module.css')
    const emptySelector = '.flowItem:is(:empty, :has(> [data-slot="conversation.chat.node"]:empty))'
    const empty = declarationsFrom(css, emptySelector)
    expect(empty).toContain('height: 0')
    expect(empty).not.toContain('display: none')
    expect(css).toContain(`:is(.column, :global([data-slot="conversation.chat.flow"])) > :not([hidden]):not(${emptySelector})`)
    expect(css).toContain(`~ :not([hidden]):not(${emptySelector})`)
  })

  it('turn notices read the secondary tier', () => {
    expect(declarationsFrom(read('TurnNotice.module.css'), '.notice')).toEqual(expect.arrayContaining([
      'font-size: var(--dsw-content-font-size-secondary)',
      'line-height: calc(20px + var(--dsw-content-font-delta-secondary))',
    ]))
  })
})
