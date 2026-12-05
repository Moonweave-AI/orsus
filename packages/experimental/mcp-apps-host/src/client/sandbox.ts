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
 * Content Security Policy of the wrapper document. `frame-src` and `child-src` here govern navigations of the app's
 * own frame: a sandboxed document may navigate itself, and CSP has no working `navigate-to`, so the wrapper is the
 * document whose policy denies every destination. The app's srcdoc load itself is not blocked by these directives.
 */
export const WRAPPER_CSP: string = 'frame-src \'none\'; child-src \'none\'; base-uri \'none\'; form-action \'none\''

/**
 * Message relay of the wrapper document. The app talks to its parent, which is this wrapper; the relay passes
 * messages between the app frame and the chat page and nothing else. A message the app sends to the top window
 * directly arrives at the chat page with the app frame as its source, which the bridge drops.
 */
const RELAY_SCRIPT = '<script>addEventListener("message",function(e){var f=document.querySelector("iframe").contentWindow;'
  + 'if(e.source===f)parent.postMessage(e.data,"*");else if(e.source===parent)f.postMessage(e.data,"*")})</script>'

/** Escape text for a double-quoted HTML attribute value. */
function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * Wrap an app's HTML in the two-frame document the chat loads. The outer wrapper carries {@link WRAPPER_CSP}, the
 * message relay, and one nested sandboxed frame whose `srcdoc` is the app. The app's policy meta element sits in
 * a head the host opens, so app markup cannot precede it, and the doctype stays first for standards mode. The app
 * HTML sits inside an escaped attribute value of the wrapper, so it cannot close the frame or reach the wrapper.
 * @param html - HTML document supplied by the MCP server.
 * @returns the complete `srcdoc` value for the outer sandboxed iframe.
 */
export function appDocument(html: string): string {
  const inner = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${APP_CSP}"></head><body>${html}`
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${WRAPPER_CSP}">`
    + '<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head>'
    + `<body>${RELAY_SCRIPT}<iframe sandbox="${SANDBOX_TOKENS.join(' ')}" srcdoc="${escapeAttribute(inner)}"></iframe>`
}
