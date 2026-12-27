// @vitest-environment jsdom
/** Public publisher suggestions require an explicit selection and preserve the editable address. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PublisherFeeds } from '../src/client/PublisherFeeds.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

describe('official feed suggestions', () => {
  it('filters across topics, then switches to a topic without selecting a URL', () => {
    const onSelect = vi.fn()
    const url = 'https://blog.iclr.cc/feed/'
    const { rerender } = render(<PublisherFeeds t={makeTranslate(zh)} value={url} disabled onSelect={onSelect} />)
    const search = screen.getByRole('searchbox', { name: zh.publisherFind })
    const change = (value: string) => fireEvent.change(search, { target: { value } })
    const take = (name: string) => screen.getByRole('button', { name })
    change('missing.invalid')
    expect(screen.getByRole('status').textContent).toBe(zh.publisherNoMatch)
    change('  ICLR.cc ')
    fireEvent.click(take(zh.publisherICLR))
    expect(take(zh.publisherICLR).getAttribute('aria-pressed')).toBe('true')
    change('联交所')
    expect(take(zh.publisherHKEX)).toBeTruthy()
    change('日本银行')
    expect(take(zh.publisherBoj)).toBeTruthy()
    fireEvent.click(take(zh.publisherGroupAcademic))
    expect(screen.queryByRole('button', { name: zh.publisherBoj })).toBeNull()
    expect(take(zh.publisherICLR).getAttribute('aria-pressed')).toBe('true')
    expect(onSelect).not.toHaveBeenCalled()
    rerender(<PublisherFeeds t={makeTranslate(zh)} value="" disabled={false} onSelect={onSelect} />)
    fireEvent.click(take(zh.publisherICLR))
    expect(onSelect).toHaveBeenCalledWith(url)
  })

  it('offers distinct HTTPS addresses in small topic lists', () => {
    const onSelect = vi.fn<(url: string) => void>()
    render(<PublisherFeeds t={makeTranslate(en)} value="" disabled={false} onSelect={onSelect} />)
    const topics = within(screen.getByRole('group', { name: en.publisherTopics })).getAllByRole('button')
    for (const topic of topics) {
      fireEvent.click(topic)
      const publishers = screen.getAllByRole('button').filter(button => !topics.includes(button))
      expect(publishers.length).toBeGreaterThan(0)
      expect(publishers.length).toBeLessThanOrEqual(10)
      for (const publisher of publishers) fireEvent.click(publisher)
    }
    const urls = onSelect.mock.calls.map(([value]) => new URL(value))
    expect(new Set(urls.map(url => url.href)).size).toBe(62)
    expect(urls).toHaveLength(62)
    expect(urls.every(url => url.protocol === 'https:' && !url.username && !url.password)).toBe(true)
  })
})
