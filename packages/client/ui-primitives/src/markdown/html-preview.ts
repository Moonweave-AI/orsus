/**
 * Hardened sandboxed HTML artifact preview helpers: strict Content Security
 * Policy injection, live Orsus `--dsw-*` theme CSS variable bridging, and
 * token-authenticated `postMessage` auto-height resizing with strict bounds.
 */

/** Strict Content Security Policy enforced inside every sandboxed HTML artifact iframe. */
export const HTML_ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ') + ';'

/** Minimum clamped preview height in pixels. */
export const HTML_PREVIEW_MIN_HEIGHT = 120

/** Maximum clamped preview height in pixels. */
export const HTML_PREVIEW_MAX_HEIGHT = 960

/** Initial preview height before the first resize message arrives. */
export const HTML_PREVIEW_DEFAULT_HEIGHT = 280

/** Message type posted from the sandboxed iframe to report its rendered content height. */
export const HTML_HEIGHT_MESSAGE_TYPE = 'orsus-html-height'

/** Message type posted from the parent host to push live theme token updates into the iframe. */
export const HTML_THEME_MESSAGE_TYPE = 'orsus-html-theme'

/** Theme snapshot extracted from the host Orsus document for bridging into an iframe. */
export interface OrsusThemeSnapshot {
  /** Resolved `light` or `dark` color scheme. */
  readonly colorScheme: 'light' | 'dark'
  /** Map of canonical `--dsw-*` CSS custom properties to resolved CSS color/length values. */
  readonly vars: Readonly<Record<string, string>>
}

const BRIDGED_TOKEN_DEFAULTS_LIGHT: Readonly<Record<string, string>> = {
  '--dsw-bg-canvas': '#ffffff',
  '--dsw-bg-surface': '#ffffff',
  '--dsw-bg-elevated': '#ffffff',
  '--dsw-bg-sunken': '#f7f7f9',
  '--dsw-bg-subtle': '#f7f7f9',
  '--dsw-text-1': '#222227',
  '--dsw-text-2': '#47484d',
  '--dsw-text-3': '#5c5d62',
  '--dsw-border-subtle': 'rgb(34 34 39 / 9%)',
  '--dsw-border-default': 'rgb(34 34 39 / 14%)',
  '--dsw-border-strong': 'rgb(34 34 39 / 24%)',
  '--dsw-accent': '#5b66d6',
  '--dsw-accent-fg': '#ffffff',
  '--dsw-accent-text': '#4a53ae',
  '--dsw-success-fg': '#09693b',
  '--dsw-success-bg': '#e0f2e5',
  '--dsw-warn-fg': '#7d5400',
  '--dsw-warn-bg': '#f9ecda',
  '--dsw-danger-fg': '#a33635',
  '--dsw-danger-bg': '#fdeae8',
  '--dsw-radius-6': '6px',
  '--dsw-radius-8': '8px',
  '--dsw-radius-12': '12px',
  '--dsw-font-family-code': 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const BRIDGED_TOKEN_DEFAULTS_DARK: Readonly<Record<string, string>> = {
  '--dsw-bg-canvas': '#131316',
  '--dsw-bg-surface': '#131316',
  '--dsw-bg-elevated': '#232327',
  '--dsw-bg-sunken': '#19191c',
  '--dsw-bg-subtle': '#19191c',
  '--dsw-text-1': '#f2f2f6',
  '--dsw-text-2': '#b9b9bd',
  '--dsw-text-3': '#9c9da1',
  '--dsw-border-subtle': 'rgb(242 242 246 / 8%)',
  '--dsw-border-default': 'rgb(242 242 246 / 13%)',
  '--dsw-border-strong': 'rgb(242 242 246 / 22%)',
  '--dsw-accent': '#5b66d6',
  '--dsw-accent-fg': '#ffffff',
  '--dsw-accent-text': '#94a4f8',
  '--dsw-success-fg': '#68ba86',
  '--dsw-success-bg': '#183422',
  '--dsw-warn-fg': '#d5a04c',
  '--dsw-warn-bg': '#3d2b0e',
  '--dsw-danger-fg': '#fc867e',
  '--dsw-danger-bg': '#4a2220',
  '--dsw-radius-6': '6px',
  '--dsw-radius-8': '8px',
  '--dsw-radius-12': '12px',
  '--dsw-font-family-code': 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const BRIDGED_TOKEN_NAMES = Object.keys(BRIDGED_TOKEN_DEFAULTS_LIGHT)

/** Reject CSS values that could break out of a style block. */
function safeCssValue(value: string): string {
  return value.replace(/[<>;{}]/g, '').trim()
}

/**
 * Sample computed Orsus `--dsw-*` design tokens and color-scheme from the live host DOM.
 * Falls back cleanly to light/dark defaults in headless or JSDOM environments.
 * @param hostElement - Optional host container element to read computed styles from.
 * @returns Resolved theme snapshot ready for iframe injection.
 */
export function collectOrsusThemeVars(hostElement?: HTMLElement | null): OrsusThemeSnapshot {
  const isDark = typeof document !== 'undefined' && (
    document.body.hasAttribute('data-ds-dark-theme')
    || document.documentElement.hasAttribute('data-ds-dark-theme')
    || document.documentElement.getAttribute('data-theme') === 'dark'
    || document.body.getAttribute('data-theme') === 'dark'
    || document.documentElement.classList.contains('dark')
  )
  const fallback = isDark ? BRIDGED_TOKEN_DEFAULTS_DARK : BRIDGED_TOKEN_DEFAULTS_LIGHT
  const vars: Record<string, string> = { ...fallback }

  if (typeof window !== 'undefined' && typeof getComputedStyle === 'function') {
    const target = hostElement ?? (typeof document !== 'undefined' ? document.body : null)
    if (target !== null) {
      const style = getComputedStyle(target)
      for (const name of BRIDGED_TOKEN_NAMES) {
        const computed = safeCssValue(style.getPropertyValue(name))
        if (computed !== '') vars[name] = computed
      }
    }
  }
  return { colorScheme: isDark ? 'dark' : 'light', vars }
}

function buildThemeCss(theme: OrsusThemeSnapshot): string {
  const declarations = Object.entries(theme.vars)
    .map(([key, val]) => `${key}:${safeCssValue(val)};`)
    .join('')
  return [
    `:root{color-scheme:${theme.colorScheme};${declarations}}`,
    'html,body{margin:0;padding:12px;box-sizing:border-box;',
    'background:var(--dsw-bg-surface);color:var(--dsw-text-1);',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;}',
    '*,*::before,*::after{box-sizing:border-box;}',
    '::-webkit-scrollbar{width:5px;height:5px;}',
    '::-webkit-scrollbar-track{background:transparent;}',
    '::-webkit-scrollbar-thumb{background:var(--dsw-border-default);border-radius:999px;}',
    '::-webkit-scrollbar-thumb:hover{background:var(--dsw-border-strong);}',
    '::-webkit-scrollbar-corner{background:transparent;}',
  ].join('')
}

/** Width in px below which a drawing that names no size is enlarged. */
const SVG_MIN_WIDTH = 240

/**
 * Give a sanitized drawing the colors and typeface of the interface. An image is its own document, so
 * `currentColor`, theme variables, and unset typefaces would otherwise fall back to black and the system default.
 * @param markup - sanitized `<svg>` markup.
 * @param theme - current Orsus theme snapshot.
 * @returns markup whose first child is the theme's style sheet; attributes on the root element keep precedence,
 *   and a missing size follows the `viewBox`.
 */
export function themeSvgMarkup(markup: string, theme: OrsusThemeSnapshot): string {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml')
  const root = doc.documentElement
  const variables = Object.entries(theme.vars).map(([key, value]) => `${key}:${safeCssValue(value)};`).join('')
  const color = root.hasAttribute('color') ? '' : 'color:var(--dsw-text-1);'
  const family = root.hasAttribute('font-family') ? '' : 'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;'
  const style = doc.createElementNS('http://www.w3.org/2000/svg', 'style')
  style.textContent = `:root{color-scheme:${theme.colorScheme};${variables}${color}${family}}`
  root.insertBefore(style, root.firstChild)
  // An image without its own size would fall back to 300 px; the coordinate system gives the intended one.
  const [, , width = 0, height = 0] = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  if (!root.hasAttribute('width') && !root.hasAttribute('height') && width > 0 && height > 0) {
    const scale = Math.max(1, SVG_MIN_WIDTH / width)
    root.setAttribute('width', String(width * scale))
    root.setAttribute('height', String(height * scale))
  }
  return new XMLSerializer().serializeToString(root)
}

function buildBridgeScript(token: string): string {
  const safeToken = JSON.stringify(token)
  const heightType = JSON.stringify(HTML_HEIGHT_MESSAGE_TYPE)
  const themeType = JSON.stringify(HTML_THEME_MESSAGE_TYPE)
  return [
    '(function(){',
    `var TOKEN=${safeToken};`,
    `var HEIGHT_TYPE=${heightType};`,
    `var THEME_TYPE=${themeType};`,
    'var lastHeight=0;',
    'function report(){',
    'var body=document.body;',
    'var doc=document.documentElement;',
    'if(!body||!doc)return;',
    'var h=Math.ceil(Math.max(body.scrollHeight,body.offsetHeight,doc.scrollHeight));',
    'if(h>0&&h!==lastHeight){',
    'lastHeight=h;',
    'window.parent.postMessage({type:HEIGHT_TYPE,token:TOKEN,height:h},"*");',
    '}',
    '}',
    'window.addEventListener("message",function(ev){',
    'var d=ev&&ev.data;',
    'if(!d||d.type!==THEME_TYPE||d.token!==TOKEN)return;',
    'var root=document.documentElement;',
    'if(d.colorScheme==="dark"||d.colorScheme==="light")root.style.colorScheme=d.colorScheme;',
    'if(d.vars&&typeof d.vars==="object"){',
    'Object.keys(d.vars).forEach(function(k){',
    'if(k.indexOf("--dsw-")===0&&typeof d.vars[k]==="string")root.style.setProperty(k,d.vars[k]);',
    '});',
    '}',
    '});',
    'window.addEventListener("load",report);',
    'if(typeof ResizeObserver==="function"){',
    'var ro=new ResizeObserver(report);',
    'ro.observe(document.documentElement);',
    '}',
    'if(typeof MutationObserver==="function"){',
    'var mo=new MutationObserver(report);',
    'mo.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});',
    '}',
    'setTimeout(report,0);',
    '})();',
  ].join('')
}

/**
 * Wrap untrusted HTML source in a CSP-hardened document with Orsus theme CSS
 * variables and a token-authenticated auto-height resize bridge.
 * @param source - Raw HTML snippet or full HTML document from a fenced block.
 * @param token - Per-iframe random nonce used to authenticate `postMessage` frames.
 * @param theme - Current Orsus theme snapshot.
 * @returns Hardened `srcdoc` HTML string.
 */
export function buildHardenedHtmlSrcdoc(source: string, token: string, theme: OrsusThemeSnapshot): string {
  const trimmed = source.trim()
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(trimmed, 'text/html')
    for (const base of [...doc.querySelectorAll('base')]) base.remove()
    for (const meta of [...doc.querySelectorAll('meta')]) {
      const equiv = meta.getAttribute('http-equiv')?.trim().toLowerCase()
      if (equiv === 'content-security-policy' || equiv === 'refresh') meta.remove()
    }
    const head = doc.head
    if (doc.documentElement.firstChild !== head) {
      doc.documentElement.insertBefore(head, doc.documentElement.firstChild)
    }

    const cspMeta = doc.createElement('meta')
    cspMeta.setAttribute('http-equiv', 'Content-Security-Policy')
    cspMeta.setAttribute('content', HTML_ARTIFACT_CSP)

    const prepended: Element[] = [cspMeta]
    if (head.querySelector('meta[charset]') === null) {
      const charsetMeta = doc.createElement('meta')
      charsetMeta.setAttribute('charset', 'utf-8')
      prepended.push(charsetMeta)
    }
    if (head.querySelector('meta[name="viewport"]') === null) {
      const viewportMeta = doc.createElement('meta')
      viewportMeta.setAttribute('name', 'viewport')
      viewportMeta.setAttribute('content', 'width=device-width,initial-scale=1')
      prepended.push(viewportMeta)
    }
    const themeStyle = doc.createElement('style')
    themeStyle.setAttribute('data-orsus-theme', 'true')
    themeStyle.textContent = buildThemeCss(theme)
    prepended.push(themeStyle)

    const bridgeScript = doc.createElement('script')
    bridgeScript.setAttribute('data-orsus-bridge', 'true')
    bridgeScript.textContent = buildBridgeScript(token)
    prepended.push(bridgeScript)

    const firstExisting = head.firstChild
    for (const node of prepended) {
      head.insertBefore(node, firstExisting)
    }
    return `<!doctype html>${doc.documentElement.outerHTML}`
  }

  /* v8 ignore start -- Browser and jsdom runtimes always provide DOMParser; fallback strips comments in bare Node. */
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${HTML_ARTIFACT_CSP}">`
  const themeStyle = `<style data-orsus-theme="true">${buildThemeCss(theme)}</style>`
  const bridgeScript = `<script data-orsus-bridge="true">${buildBridgeScript(token)}</script>`
  const injectedHead = `${cspMeta}<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${themeStyle}${bridgeScript}`
  const withoutComments = trimmed
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<meta[^>]+http-equiv\s*=\s*["']?(?:content-security-policy|refresh)["']?[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
  if (/<head\b[^>]*>/i.test(withoutComments)) {
    return withoutComments.replace(/<head\b[^>]*>/i, match => `${match}${injectedHead}`)
  }
  if (/<html\b[^>]*>/i.test(withoutComments)) {
    return withoutComments.replace(/<html\b[^>]*>/i, match => `${match}<head>${injectedHead}</head>`)
  }
  return `<!doctype html><html><head>${injectedHead}</head><body>${withoutComments}</body></html>`
  /* v8 ignore stop */
}

/**
 * Validate and clamp an incoming `postMessage` height report from a sandboxed HTML iframe.
 * Rejects messages from mismatched windows, non-opaque origins, wrong tokens, or non-finite values.
 * @param event - Incoming browser `MessageEvent`.
 * @param expectedWindow - Exact `iframe.contentWindow` expected to send the message.
 * @param expectedToken - Instance nonce token embedded in the iframe `srcdoc`.
 * @param maxHeight - Upper clamp ceiling in pixels (defaults to {@link HTML_PREVIEW_MAX_HEIGHT}).
 * @returns Clamped height in pixels, or undefined when the message is rejected.
 */
export function parseHtmlHeightMessage(
  event: MessageEvent,
  expectedWindow: Window | null,
  expectedToken: string,
  maxHeight: number = HTML_PREVIEW_MAX_HEIGHT,
): number | undefined {
  if (expectedWindow === null || event.source !== expectedWindow) return undefined
  // Sandboxed iframes without allow-same-origin emit opaque origin 'null' (JSDOM synthetic events may use '').
  if (event.origin !== 'null' && event.origin !== '') return undefined
  const data: unknown = event.data
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined
  const record = data as Record<string, unknown>
  if (record['type'] !== HTML_HEIGHT_MESSAGE_TYPE || record['token'] !== expectedToken) return undefined
  const rawHeight = record['height']
  if (typeof rawHeight !== 'number' || !Number.isFinite(rawHeight)) return undefined
  const ceiling = Math.min(HTML_PREVIEW_MAX_HEIGHT, Math.max(HTML_PREVIEW_MIN_HEIGHT, maxHeight))
  return Math.min(ceiling, Math.max(HTML_PREVIEW_MIN_HEIGHT, Math.ceil(rawHeight)))
}
