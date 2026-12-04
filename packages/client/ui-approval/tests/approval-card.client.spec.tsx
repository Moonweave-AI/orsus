// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { approvalCardOf, MAX_CARD_LINES, MAX_CARD_TEXT } from '../src/client/approval-card.ts'
import { ApprovalCardView, type ApprovalCardTranslate } from '../src/client/ApprovalCardView.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

const t: ApprovalCardTranslate = (key, params) => en[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name]))

describe('approvalCardOf', () => {
  it('ignores tools without a card, missing or malformed arguments and arguments with nothing to show', () => {
    expect(approvalCardOf('read', '{"a":1}')).toBeUndefined()
    expect(approvalCardOf('environment', undefined)).toBeUndefined()
    expect(approvalCardOf('environment', 'not json')).toBeUndefined()
    expect(approvalCardOf('environment', '[1]')).toBeUndefined()
    expect(approvalCardOf('environment', '{"action":"restore"}')).toBeDefined()
    expect(approvalCardOf('campaign', '{"action":"status"}')).toBeUndefined()
    expect(approvalCardOf('campaign', '{"action":"package"}')).toBeUndefined()
    expect(approvalCardOf('capability_request', '{"entry":"  "}')).toBeUndefined()
  })

  it('shows an egress widening as added and removed hosts', () => {
    const card = approvalCardOf('egress_policy', JSON.stringify({ add: ['api.example.com', { nested: true }], remove: 'old.example.com', posture: 'balanced', deny: [{ nested: true }] }))
    expect(card).toMatchObject({
      kind: 'egress', takeover: false, omitted: 0,
      rows: [{ label: 'posture', value: 'balanced' }],
      lines: [{ sign: '+', text: 'api.example.com' }, { sign: '-', text: 'old.example.com' }],
    })
  })

  it('shows a capability install with the access it adds', () => {
    const card = approvalCardOf('capability_request', JSON.stringify({
      entry: 'pack-design', scope: 'environment e1', reason: 'Needs Inkscape', domains: ['fonts.example.com'], credentials: ['figma'], permissions: ['write'],
    }))
    expect(card?.rows.map(row => row.label)).toEqual(['capability', 'scope', 'reason'])
    expect(card?.lines.map(line => line.text)).toEqual(['network: fonts.example.com', 'credential: figma', 'permission: write'])
  })

  it('shows an environment change as its network, gpu and image diff', () => {
    const card = approvalCardOf('environment', JSON.stringify({
      action: 'request_change', change: 'widen_network', domains: ['api.example.com'], gpus: 1, image: 'node:22', reason: 'build',
    }))
    expect(card?.rows.map(row => row.label)).toEqual(['action', 'change', 'reason'])
    expect(card?.lines).toEqual([
      { sign: '+', text: 'network: api.example.com' }, { sign: '+', text: 'gpus: 1' }, { sign: '~', text: 'image: node:22' },
    ])
    expect(approvalCardOf('environment', JSON.stringify({ action: 'restore', snapshotId: 'snap-1' }))?.rows)
      .toEqual([{ label: 'action', value: 'restore' }, { label: 'snapshot', value: 'snap-1' }])
  })

  it('previews an external send with its recipients, subject and body', () => {
    expect(approvalCardOf('mcp_send', JSON.stringify({ to: ['a@x.test', 'b@x.test'], subject: 'Hi', body: 'Hello there' }))).toMatchObject({
      kind: 'send', text: 'Hello there', rows: [{ label: 'to', value: 'a@x.test, b@x.test' }, { label: 'subject', value: 'Hi' }],
    })
    expect(approvalCardOf('send_message', JSON.stringify({ to: 'ops', text: 'Deploy done' }))?.text).toBe('Deploy done')
    expect(approvalCardOf('channel_send', JSON.stringify({ message: 'Hey' }))).toMatchObject({ text: 'Hey', rows: [] })
  })

  it('summarizes a publish package from the campaign tool', () => {
    const card = approvalCardOf('campaign', JSON.stringify({ action: 'package', name: 'paper-v1', version: '1.0', destination: 'arXiv', files: ['main.tex', 'refs.bib'] }))
    expect(card).toMatchObject({ kind: 'publish', lines: [{ sign: '=', text: 'main.tex' }, { sign: '=', text: 'refs.bib' }] })
    expect(card?.rows.map(row => row.value)).toEqual(['paper-v1', '1.0', 'arXiv'])
  })

  it('summarizes a checkout with items, discounts, total and only an inline screenshot', () => {
    const shot = 'data:image/png;base64,AAAA'
    const card = approvalCardOf('checkout', JSON.stringify({
      merchant: 'Shop', item: 'Lamp', currency: 'EUR', total: '37.00', items: [{ name: 'Lamp', quantity: 2, price: '20.00' }, { name: 'Bulb' }, { price: '1' }, null],
      discounts: ['SPRING -3.00'], screenshot: shot,
    }))
    expect(card).toMatchObject({
      kind: 'checkout', takeover: true, screenshot: shot,
      lines: [{ sign: '=', text: 'Lamp  ×2  20.00' }, { sign: '=', text: 'Bulb' }, { sign: '-', text: 'SPRING -3.00' }],
    })
    expect(card?.rows).toContainEqual({ label: 'total', value: '37.00 EUR' })
    expect(approvalCardOf('commerce_checkout', JSON.stringify({ merchant: 'Shop', total: '5', screenshot: 'https://tracker.example/x.png' }))).toMatchObject({
      screenshot: undefined, rows: [{ label: 'merchant', value: 'Shop' }, { label: 'total', value: '5' }],
    })
    expect(approvalCardOf('checkout', JSON.stringify({ merchant: 'S', screenshot: `data:image/png;base64,${'A'.repeat(2_000_001)}` }))?.screenshot).toBeUndefined()
  })

  it('bounds the lines and the text it shows', () => {
    const hosts = Array.from({ length: MAX_CARD_LINES + 3 }, (_, index) => `h${String(index)}.test`)
    const card = approvalCardOf('egress_policy', JSON.stringify({ add: hosts }))
    expect(card?.lines).toHaveLength(MAX_CARD_LINES)
    expect(card?.omitted).toBe(3)
    const long = approvalCardOf('mcp_send', JSON.stringify({ body: 'x'.repeat(MAX_CARD_TEXT + 10) }))
    expect(long?.text).toHaveLength(MAX_CARD_TEXT + 1)
    expect(long?.text?.endsWith('…')).toBe(true)
  })
})

describe('ApprovalCardView', () => {
  it('renders values as text and offers the takeover only when asked for and handled', () => {
    const card = approvalCardOf('checkout', JSON.stringify({
      merchant: '<b>Shop</b>', total: '9', items: [{ name: 'Lamp' }], discounts: ['SPRING'], screenshot: 'data:image/png;base64,AAAA',
    }))!
    const open = vi.fn()
    const { container, rerender } = render(<ApprovalCardView card={card} t={t} onOpenTakeover={open} />)
    expect(screen.getByText('<b>Shop</b>')).toBeTruthy()
    expect(container.querySelector('b')).toBeNull()
    expect(screen.getByRole('img', { name: en['card.screenshot'] })).toBeTruthy()
    expect(screen.getByText(en['card.diff.remove'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['card.takeover'] }))
    expect(open).toHaveBeenCalledTimes(1)
    rerender(<ApprovalCardView card={card} t={t} />)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows the omitted count and every other kind without a takeover', () => {
    const card = approvalCardOf('egress_policy', JSON.stringify({ add: Array.from({ length: MAX_CARD_LINES + 2 }, (_, index) => `h${String(index)}`) }))!
    render(<ApprovalCardView card={card} t={t} onOpenTakeover={() => undefined} />)
    expect(screen.getByText('2 more not shown')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows a message preview in a text block', () => {
    render(<ApprovalCardView card={approvalCardOf('mcp_send', JSON.stringify({ to: 'ops', body: 'Deploy <done>' }))!} t={t} />)
    expect(screen.getByText('Deploy <done>')).toBeTruthy()
    expect(screen.getByText('ops')).toBeTruthy()
  })

  it('has Chinese copy for every card key', () => {
    for (const key of Object.keys(en)) expect(zh).toHaveProperty([key])
  })
})
