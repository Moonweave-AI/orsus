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
  '--dsw-bg-canvas': '#f4f4f6',
  '--dsw-bg-surface': '#ffffff',
  '--dsw-bg-elevated': '#f8f8fa',
  '--dsw-bg-sunken': '#f4f4f6',
  '--dsw-bg-subtle': '#f4f4f6',
  '--dsw-text-1': '#09090b',
  '--dsw-text-2': '#3f3f46',
  '--dsw-text-3': '#52525b',
  '--dsw-border-subtle': 'rgba(9, 9, 11, 0.08)',
  '--dsw-border-default': 'rgba(9, 9, 11, 0.14)',
  '--dsw-border-strong': 'rgba(9, 9, 11, 0.24)',
  '--dsw-accent': '#9157d4',
  '--dsw-accent-fg': '#ffffff',
  '--dsw-accent-text': '#7a3fbb',
  '--dsw-success-fg': '#067647',
  '--dsw-success-bg': 'rgba(6, 118, 71, 0.1)',
  '--dsw-warn-fg': '#92400e',
  '--dsw-warn-bg': 'rgba(146, 64, 14, 0.1)',
  '--dsw-danger-fg': '#b42318',
  '--dsw-danger-bg': 'rgba(180, 35, 24, 0.1)',
  '--dsw-radius-6': '6px',
  '--dsw-radius-8': '8px',
  '--dsw-radius-12': '12px',
  '--dsw-font-family-code': 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const BRIDGED_TOKEN_DEFAULTS_DARK: Readonly<Record<string, string>> = {
  '--dsw-bg-canvas': '#09090b',
  '--dsw-bg-surface': '#0e0e11',
  '--dsw-bg-elevated': '#1e1e24',
  '--dsw-bg-sunken': '#0b0b0e',
  '--dsw-bg-subtle': '#141418',
  '--dsw-text-1': '#ffffff',
  '--dsw-text-2': '#d4d4d8',
  '--dsw-text-3': '#a1a1aa',
  '--dsw-border-subtle': 'rgba(255, 255, 255, 0.08)',
  '--dsw-border-default': 'rgba(255, 255, 255, 0.14)',
  '--dsw-border-strong': 'rgba(255, 255, 255, 0.24)',
  '--dsw-accent': '#a974e6',
  '--dsw-accent-fg': '#ffffff',
  '--dsw-accent-text': '#c49cf2',
  '--dsw-success-fg': '#4ade80',
  '--dsw-success-bg': 'rgba(74, 222, 128, 0.14)',
  '--dsw-warn-fg': '#fbbf24',
  '--dsw-warn-bg': 'rgba(251, 191, 36, 0.14)',
  '--dsw-danger-fg': '#f87171',
  '--dsw-danger-bg': 'rgba(248, 113, 113, 0.14)',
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
  ].join('')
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
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${HTML_ARTIFACT_CSP}">`
  const themeStyle = `<style data-orsus-theme="true">${buildThemeCss(theme)}</style>`
  const bridgeScript = `<script data-orsus-bridge="true">${buildBridgeScript(token)}</script>`
  const injectedHead = `${cspMeta}<meta name="viewport" content="width=device-width,initial-scale=1">${themeStyle}${bridgeScript}`

  if (/<!doctype|<html\b/i.test(trimmed)) {
    // Strip any author-supplied <meta http-equiv="Content-Security-Policy"> or <base> tags before injecting ours.
    const sanitized = trimmed
      .replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '')
      .replace(/<base\b[^>]*>/gi, '')
    if (/<head\b[^>]*>/i.test(sanitized)) {
      return sanitized.replace(/<head\b[^>]*>/i, match => `${match}${injectedHead}`)
    }
    if (/<html\b[^>]*>/i.test(sanitized)) {
      return sanitized.replace(/<html\b[^>]*>/i, match => `${match}<head>${injectedHead}</head>`)
    }
    return `<!doctype html><html><head>${injectedHead}</head><body>${sanitized}</body></html>`
  }

  return [
    '<!doctype html>',
    `<html><head><meta charset="utf-8">${injectedHead}</head><body>`,
    trimmed,
    '</body></html>',
  ].join('')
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
