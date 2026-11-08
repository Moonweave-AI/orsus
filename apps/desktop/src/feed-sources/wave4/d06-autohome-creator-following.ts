/** The current Chejiahao account's native followed-creator feed. */
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError } from '../../feed-descriptor.ts'

const mobile = 'https://chejiahao.m.autohome.com.cn'
const works = 'https://chejiahao.autohome.com.cn'
const followingPage = mobile + '/authors?ismySelf=1'
const itemId = /^[1-9]\d{0,15}$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

async function renderedFeed(page: IPage, actor: string, after: number) {
  for (let poll = 0; poll < 12; poll++) {
    const value = record(await page.evaluate<unknown>(`(() => {
      const { target, actor, after } = ${JSON.stringify({ target: followingPage, actor, after })};
      if (location.origin === 'https://account.m.autohome.com.cn') return { signedOut: true };
      if (location.href !== target || document.querySelector('.athm-19nav-channel__title')?.textContent?.trim() !== '我的关注') return null;
      const login = window.UserHelper?.Islogin?.();
      if (login === false) return { signedOut: true };
      if (login !== true) return null;
      const cookie = new URLSearchParams(document.cookie.split(';').map(value => value.trim()).join('&'));
      if (cookie.getAll('autouserid').length !== 1 || cookie.getAll('clubUserShow').length !== 1
        || cookie.get('autouserid') !== actor || cookie.get('clubUserShow')?.split('|')[0] !== actor) return { signedOut: true };
      const list = document.querySelector('.pgc-myfocus > section[data-action="listview"][data-show-type="1"]');
      if (!list) return null;
      const cards = [...list.querySelectorAll(':scope > .module-card[data-info-id]')];
      if (cards.length <= after) return null;
      const config = window.config?.page;
      return { total: config?.totalcount, count: cards.length, start: config?.start, pageSize: config?.pagesize,
        empty: Boolean(list.parentElement.querySelector('.module-null p')?.textContent?.includes('还没有关注作者')),
        rows: cards.map(card => {
          const id = card.getAttribute('data-info-id');
          const kind = card.getAttribute('data-info-type');
          const item = [...card.querySelectorAll('[data-listview-go-info="true"][data-infoid]')]
            .find(element => element.getAttribute('data-infoid') === id && element.getAttribute('data-infotype') === kind);
          return { id, kind, title: item?.querySelector(':scope > p')?.textContent, author: card.querySelector('.bottomInfo .user strong')?.textContent,
            date: card.querySelector('.bottomInfo .publishDate')?.textContent };
        }),
      };
    })()`))
    if (value?.signedOut === true) throw new FeedAuthRequiredError()
    if (value) return value
    if (poll < 11) await page.wait(0.2)
  }
  throw new Error('Autohome did not render the current account’s followed creator updates')
}

/** Read the provider's followed creator posts for the verified Autohome account.
 * @param page - Browser using the verified account’s provider session.
 * @param actor - Current actor already verified on the Autohome account page.
 * @param limit - Maximum returned works.
 * @returns Recent native items in the provider’s order.
 */
export async function readChejiahaoFollowedWorks(page: IPage, actor: string, limit: number) {
  await page.goto(followingPage)
  let view = await renderedFeed(page, actor, -1)
  let start = 1
  const total = count(view.total)
  const pageSize = count(view.pageSize)
  if (total === undefined || !pageSize) throw new Error('Autohome did not show the followed feed pagination')
  for (;;) {
    const rendered = count(view.count)
    if (rendered === undefined || rendered > total || view.total !== total || view.start !== start
      || !Array.isArray(view.rows) || view.rows.length !== rendered || (!rendered && (total > 0 || view.empty !== true))) {
      throw new Error('Autohome did not confirm the current account’s followed works')
    }
    const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const value of view.rows) {
      const row = record(value)
      if (row?.kind !== '1' && row?.kind !== '2' && row?.kind !== '3') continue
      const id = text(row.id)
      const title = text(row.title)
      const author = text(row.author)
      if (!id || !itemId.test(id) || rows.has(id) || !title || !author) {
        throw new Error('Autohome returned a followed work without a distinct identity')
      }
      const summary = [author, text(row.date)].filter(Boolean).join(' · ')
      rows.set(id, { id, title, url: works + '/info/' + id, summary })
    }
    if (rows.size >= limit || rendered >= total) return [...rows.values()].slice(0, limit)
    const clicked = await page.evaluate<unknown>(`(() => {
      const { target, start } = ${JSON.stringify({ target: followingPage, start })};
      if (location.href !== target || window.config?.page?.start !== start) return false;
      const next = document.querySelector('.pgc-myfocus [data-action="loadmore"]:not(.fn-hide)');
      if (!next) return false;
      next.click();
      return true;
    })()`)
    if (clicked !== true) throw new Error('Autohome did not advance the followed creator feed')
    start += pageSize
    view = await renderedFeed(page, actor, rendered)
  }
}
