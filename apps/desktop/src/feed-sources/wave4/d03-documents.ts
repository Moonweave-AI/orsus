/** Text from the guest-visible editor for selected public collaborative documents. */
import { defineFeedSource, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const SHIMO = 'https://shimo.im'
const TENCENT = 'https://docs.qq.com'
const SHIMO_PATH = /^\/docs\/([A-Za-z0-9]{8,64})\/?$/
const TENCENT_PATH = /^\/(?:aio|doc)\/([A-Za-z0-9]{8,128})\/?$/
const MAX_TEXT = 32_000

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function selectedUrl(value: unknown, origin: string, pattern: RegExp): { url: URL; id: string } {
  const link = typeof value === 'string' ? URL.parse(value) : undefined
  const id = link && pattern.exec(link.pathname)?.[1]
  if (!link || !id || link.origin !== origin || link.username || link.password || link.search || link.hash) {
    throw new Error('Invalid public document URL')
  }
  return { url: new URL(link.pathname.replace(/\/$/, ''), origin), id }
}

const readShimo: LocalFeedReader = async ({ page, args, fetch }) => {
  if (!page) throw new Error('Shimo public document requires a guest browser')
  const { url, id } = selectedUrl(args.url, SHIMO, SHIMO_PATH)
  const response = await fetch(new URL(`/lizard-api/files/${id}`, SHIMO), {
    headers: { accept: 'application/json', referer: url.href },
  })
  if (!response.ok) throw new Error(`Shimo returned HTTP ${response.status}`)
  const doc = record(await response.json())
  const permissions = record(doc?.permissions)
  const title = typeof doc?.name === 'string' ? doc.name.trim() : ''
  if (doc?.guid !== id || doc.url !== url.pathname || doc.passwordProtected !== false || doc.isDelete !== 0 || doc.isFolder !== false
    || permissions?.readable !== true || permissions.copyable !== true || !title) {
    throw new Error('Shimo did not grant public text access')
  }
  await page.goto(url.href)
  const selector = '.hk-editor-content'
  await page.wait({ selector })
  const content = await page.evaluate(({ href, selector, limit }) => {
    const target = new URL(href)
    if (location.origin !== target.origin || location.pathname.replace(/\/$/, '') !== target.pathname) {
      throw new Error('Shimo opened a different document')
    }
    const editor = document.querySelector(selector)
    const text = editor instanceof HTMLElement ? editor.innerText.trim() : ''
    if (!text) throw new Error('Shimo public document has no readable text')
    return { format: 'text', text: text.slice(0, limit), ...(text.length > limit && { truncated: true }) }
  }, { href: url.href, selector, limit: MAX_TEXT })
  return [{ id, title, url: url.href, content }]
}

const readTencent: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Tencent public document requires a guest browser')
  const { url } = selectedUrl(args.url, TENCENT, TENCENT_PATH)
  const canvas = url.pathname.startsWith('/doc/')
  await page.goto(url.href)
  const selector = canvas ? 'canvas.melo-page-main-view' : '#root-editable'
  await page.wait({ selector })
  const item = await page.evaluate(async ({ href, selector, canvas, limit }) => {
    function record(value: unknown): Record<string, unknown> | undefined {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
      return Object.fromEntries(Object.entries(value))
    }
    function field(value: unknown, name: string): unknown {
      return value !== null && typeof value === 'object' ? Reflect.get(value, name) : undefined
    }
    function call(value: unknown, name: string, ...args: unknown[]): unknown {
      const method = field(value, name)
      if (typeof method !== 'function') throw new Error('Tencent document editor is unavailable')
      return Reflect.apply(method, value, args)
    }
    const target = new URL(href)
    if (location.origin !== target.origin || location.pathname.replace(/\/$/, '') !== target.pathname) {
      throw new Error('Tencent opened a different document')
    }
    const state = record(Reflect.get(window, 'basicClientVars'))
    const access = record(record(state?.authInfo)?.attribute)
    const info = record(state?.docInfo)
    const pad = record(info?.padInfo)
    const id = pad?.padId
    const title = typeof pad?.padTitle === 'string' ? pad.padTitle.trim() : ''
    const share = typeof info?.shareLink === 'string' ? URL.parse(info.shareLink, target.origin) : undefined
    if (access?.canRead !== true || access.canCopy !== true || access.canCopyOut !== true || info?.docStatus !== 0
      || share?.origin !== target.origin || share.pathname.replace(/\/$/, '') !== target.pathname || share.username || share.password
      || pad?.padType !== (canvas ? 'doc' : 'smartcanvas') || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || !title) {
      throw new Error('Tencent did not grant public text access')
    }
    let text = ''
    let truncated = false
    if (canvas) {
      const editor = field(field(window, 'pad'), 'editor')
      await call(editor, 'getRenderFinishAllPromise')
      if (location.href !== href || call(editor, 'isCopyable') !== true) throw new Error('Tencent did not grant public text access')
      // Use the editor's normal copy projection for the rendered main text.
      const engine = field(field(editor, 'state'), 'dataEngine')
      const stories = call(call(engine, 'getDataStream'), 'getStoryStream')
      const range = field(call(stories, 'getMainStoryInfo'), 'range')
      const length = field(range, 'len')
      if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1) throw new Error('Tencent document text range is unavailable')
      truncated = length > limit
      const selection = truncated ? call(call(range, 'clone'), 'backwardExpand', limit - length) : range
      const plain = field(call(editor, 'getCopyContent', selection), 'plain')
      text = typeof plain === 'string' ? plain.trim() : ''
    } else {
      const editor = document.querySelector(selector)
      text = editor instanceof HTMLElement ? editor.innerText.trim() : ''
    }
    if (!text) throw new Error('Tencent public document has no readable text')
    return { id, title, url: href, content: { format: 'text', text: text.slice(0, limit), ...((truncated || text.length > limit) && { truncated: true }) } }
  }, { href: url.href, selector, canvas, limit: MAX_TEXT })
  return [item]
}

/** Reads guest-copyable text from public Shimo and Tencent documents. */
export const d03PublicDocumentFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('石墨文档公开页', SHIMO, {}, {
    detail: {
      input: 'url',
      command: {
        driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [SHIMO],
        parameters: [{ name: 'url', required: true }],
        input: { kind: 'url', argument: 'url', pattern: 'https://shimo\\.im/docs/[A-Za-z0-9]{8,64}/?' },
        read: readShimo,
      },
    },
  }),
  defineFeedSource('腾讯文档公开页', TENCENT, {}, {
    detail: {
      input: 'url',
      command: {
        driver: 'local', browser: true, authentication: 'anonymous', args: {},
        parameters: [{ name: 'url', required: true }],
        input: { kind: 'url', argument: 'url', pattern: 'https://docs\\.qq\\.com/(?:aio|doc)/[A-Za-z0-9]{8,128}/?' },
        read: readTencent,
      },
    },
  }),
]
