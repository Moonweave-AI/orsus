/** Isolation policy of the iframe that runs an MCP app: sandbox tokens, Content Security Policy, and document wrapper. */

/**
 * Sandbox tokens granted to an app. Scripts run, but the document has an opaque origin, so it cannot
 * read cookies or storage, reach the parent document, navigate the top window, open popups, submit forms,
 * or show modals; each of those needs a token absent from this list.
 */
export const SANDBOX_TOKENS: readonly string[] = ['allow-scripts']

/** Sandbox tokens whose presence would let an app escape; used by tests and the renderer's own assertion. */
export const FORBIDDEN_SANDBOX_TOKENS: readonly string[] = [
  'allow-same-origin',
  'allow-top-navigation',
  'allow-top-navigation-by-user-activation',
  'allow-top-navigation-to-custom-protocols',
  'allow-popups',
  'allow-popups-to-escape-sandbox',
  'allow-forms',
  'allow-modals',
  'allow-downloads',
  'allow-storage-access-by-user-activation',
]

/**
 * Content Security Policy applied to every app document. Inline script and style are allowed because an
 * MCP app is one self-contained HTML file; every network, frame, plugin, base, and form destination is denied.
 */
export const APP_CSP: string = [
  'default-src \'none\'',
  'script-src \'unsafe-inline\'',
  'style-src \'unsafe-inline\'',
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  'connect-src \'none\'',
  'frame-src \'none\'',
  'child-src \'none\'',
  'worker-src \'none\'',
  'object-src \'none\'',
  'base-uri \'none\'',
  'form-action \'none\'',
].join('; ')

/**
 * Wrap an app's HTML so the Content Security Policy is in force before any app markup is parsed.
 * The policy element sits in a head the host opens, so app markup cannot precede it, and the
 * doctype stays first so the document renders in standards mode.
 * @param html - HTML document supplied by the MCP server.
 * @returns the complete `srcdoc` value for the sandboxed iframe.
 */
export function appDocument(html: string): string {
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${APP_CSP}"></head><body>${html}`
}
