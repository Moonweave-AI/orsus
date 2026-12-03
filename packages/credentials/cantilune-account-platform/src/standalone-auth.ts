/** First-party loopback PKCE authorization flow for standalone Cantilune deployments. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** External OAuth provider readiness rendered on the standalone authorize page. */
export interface StandaloneOAuthProviderState {
  /** Whether a direct OAuth redirect or configured broker is ready for this provider. */
  readonly redirectReady: boolean
  /** Current provider configuration mode reported by the Host. */
  readonly mode: 'broker' | 'oauth-pkce' | 'device-flow' | 'unconfigured'
  /** Configured client identifier when present, used to prefill incomplete GitHub setup. */
  readonly clientId?: string
}

/** Parameters for one standalone PKCE authorization attempt. */
export interface StandalonePkceParams {
  /** Unguessable OAuth state bound to the attempt. */
  readonly state: string
  /** Base64url-encoded SHA-256 PKCE code challenge. */
  readonly codeChallenge: string
  /** Loopback callback URL that receives the issued authorization code. */
  readonly redirectUri: string
  /** Form CSRF nonce embedded in the authorize page. */
  readonly nonce: string
  /** Epoch millisecond deadline after which authorization and redemption fail. */
  readonly expiresAt: number
}

/** Result of redeeming a single-use standalone authorization code with a PKCE verifier. */
export type StandaloneRedeemResult =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly reason: 'invalid-code' | 'code-used' | 'expired' | 'invalid-verifier' }

/** Options for rendering the first-party Cantilune browser sign-in page. */
export interface StandaloneAuthorizePageOptions {
  /** Wire locale for copy selection. */
  readonly locale: 'en_US' | 'zh_CN'
  /** OAuth state round-tripped through the form. */
  readonly state: string
  /** Form CSRF nonce round-tripped through the form. */
  readonly nonce: string
  /** CSP nonce for inline style and script elements. */
  readonly cspNonce: string
  /** Exact OAuth callback URL to register at Google Cloud Console or GitHub OAuth Apps. */
  readonly callbackUrl: string
  /** Readiness state of Google and GitHub OAuth providers on this Host. */
  readonly providers: {
    readonly google: StandaloneOAuthProviderState
    readonly github: StandaloneOAuthProviderState
  }
  /** Optional href targets for the explicit EN / 中文 language toggle links. */
  readonly languageUrls?: {
    readonly en: string
    readonly zh: string
  }
  /** Explicit light or dark theme from `?theme=`, or undefined to follow system preference. */
  readonly theme?: 'light' | 'dark'
  /** Active authentication tab on initial render. */
  readonly mode?: 'login' | 'register'
  /** When set, expands the inline OAuth Client ID setup panel for the chosen provider. */
  readonly oauthSetupProvider?: 'google' | 'github'
  /** Optional prefilled OAuth Client ID after a setup validation failure. */
  readonly oauthClientId?: string
  /** Optional prefilled email value after a validation failure. */
  readonly email?: string
  /** Optional prefilled display name after a validation failure. */
  readonly name?: string
  /** Optional localized error message shown above the form. */
  readonly error?: string
  /** Optional localized informational notice shown inside the OAuth setup panel. */
  readonly oauthNotice?: string
}

/**
 * Constant-time UTF-8 string comparison for state, nonce, code, and PKCE digests.
 * @param received - candidate string from an incoming request or caller.
 * @param expected - trusted expected secret or digest.
 * @returns true only when both strings have identical UTF-8 bytes.
 */
export function constantTimeEqual(received: string | null | undefined, expected: string): boolean {
  if (received === null || received === undefined) return false
  const left = Buffer.from(received, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  if (left.byteLength !== right.byteLength) return false
  return timingSafeEqual(left, right)
}

/**
 * Verify a PKCE S256 code verifier against its expected challenge.
 * @param verifier - raw PKCE verifier generated at sign-in start.
 * @param expectedChallenge - base64url SHA-256 challenge bound to the authorization request.
 * @returns true when `verifier` is non-empty and hashes to `expectedChallenge`.
 */
export function verifyPkceS256(verifier: string, expectedChallenge: string): boolean {
  if (verifier === '' || expectedChallenge === '') return false
  const derived = createHash('sha256').update(verifier).digest('base64url')
  return constantTimeEqual(derived, expectedChallenge)
}

/**
 * Parse an optional theme query parameter for the standalone authorize page.
 * @param value - raw `?theme=` query parameter value.
 * @returns `'light'` or `'dark'` when explicitly requested, otherwise undefined.
 */
export function parseStandaloneTheme(value: string | null | undefined): 'light' | 'dark' | undefined {
  if (value === 'light' || value === 'dark') return value
  return undefined
}

/**
 * Parse an optional language selector from query or form fields.
 * @param value - raw `lang` field (`en`, `zh`, `en_US`, `zh_CN`).
 * @param fallback - locale from the initiating client metadata.
 * @returns resolved wire locale for the authorize page.
 */
export function parseStandaloneLocale(value: string | null | undefined, fallback: 'en_US' | 'zh_CN'): 'en_US' | 'zh_CN' {
  if (value === 'zh' || value === 'zh_CN' || value === 'zh-CN') return 'zh_CN'
  if (value === 'en' || value === 'en_US' || value === 'en-US') return 'en_US'
  return fallback
}

/**
 * Parse an optional authentication tab mode (`login` or `register`).
 * @param value - raw `mode` query or form field.
 * @returns `'register'` when explicitly requested, otherwise `'login'`.
 */
export function parseStandaloneMode(value: string | null | undefined): 'login' | 'register' {
  return value === 'register' ? 'register' : 'login'
}

/**
 * Parse an optional external OAuth provider name for setup disclosure.
 * @param value - raw provider parameter.
 * @returns `'google'` or `'github'` when matched, otherwise undefined.
 */
export function parseStandaloneOAuthProvider(value: string | null | undefined): 'google' | 'github' | undefined {
  if (value === 'google' || value === 'github') return value
  return undefined
}

/**
 * Per-attempt standalone PKCE state holding the pending challenge, CSRF nonce, and single-use code.
 */
export class StandalonePkceFlow {
  private issued: { readonly code: string; readonly userId: string; used: boolean } | undefined

  /** @param params - immutable PKCE and request-binding parameters for this attempt. */
  constructor(readonly params: StandalonePkceParams) {}

  /**
   * Validate query parameters on `GET /auth/authorize`.
   * @param query - parsed URL query parameters.
   * @returns true when state, code_challenge, and optional redirect_uri match this attempt.
   */
  matchesAuthorizeQuery(query: URLSearchParams): boolean {
    if (query.getAll('state').length !== 1 || !constantTimeEqual(query.get('state'), this.params.state)) return false
    if (query.getAll('code_challenge').length !== 1
      || !constantTimeEqual(query.get('code_challenge'), this.params.codeChallenge)) return false
    const method = query.get('code_challenge_method')
    if (method !== null && method !== 'S256') return false
    const redirectUri = query.get('redirect_uri')
    if (redirectUri !== null && redirectUri !== this.params.redirectUri) return false
    const nonce = query.get('nonce')
    if (nonce !== null && !constantTimeEqual(nonce, this.params.nonce)) return false
    return true
  }

  /**
   * Validate state and CSRF nonce submitted to `POST /auth/complete`.
   * @param form - parsed URL-encoded form body.
   * @returns true when both state and nonce match this attempt.
   */
  matchesCompleteForm(form: URLSearchParams): boolean {
    return form.getAll('state').length === 1
      && constantTimeEqual(form.get('state'), this.params.state)
      && form.getAll('nonce').length === 1
      && constantTimeEqual(form.get('nonce'), this.params.nonce)
  }

  /**
   * Issue a single-use authorization code bound to one authenticated local directory user.
   * @param userId - directory user identifier to activate after PKCE verification.
   * @returns opaque random authorization code.
   */
  issueCode(userId: string): string {
    const code = randomBytes(32).toString('base64url')
    this.issued = { code, userId, used: false }
    return code
  }

  /**
   * Redeem the issued single-use code after verifying expiry and the PKCE S256 verifier.
   * @param code - authorization code received at `/oauth/callback`.
   * @param codeVerifier - PKCE verifier owned by the initiating sign-in attempt.
   * @param now - current epoch timestamp in milliseconds.
   * @returns the bound user id on success, or a structured failure reason.
   */
  redeemCode(code: string, codeVerifier: string, now = Date.now()): StandaloneRedeemResult {
    if (now >= this.params.expiresAt) return { ok: false, reason: 'expired' }
    if (this.issued === undefined || !constantTimeEqual(code, this.issued.code)) {
      return { ok: false, reason: 'invalid-code' }
    }
    if (this.issued.used) return { ok: false, reason: 'code-used' }
    if (!verifyPkceS256(codeVerifier, this.params.codeChallenge)) {
      return { ok: false, reason: 'invalid-verifier' }
    }
    this.issued.used = true
    return { ok: true, userId: this.issued.userId }
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => {
    if (char === '&') return '&amp;'
    if (char === '<') return '&lt;'
    if (char === '>') return '&gt;'
    return '&quot;'
  })
}

const CANTILUNE_CRESCENT_SVG = '<svg viewBox="0 0 28 28" width="22" height="22" fill="none" aria-hidden="true"><circle cx="14" cy="14" r="10.5" stroke="currentColor" stroke-opacity="0.22" stroke-width="1"/><path d="M17.6 6.4a8.2 8.2 0 1 0 4.0 13.7A6.6 6.6 0 0 1 17.6 6.4Z" fill="currentColor"/><circle cx="19.6" cy="9.2" r="1.4" fill="currentColor" fill-opacity="0.92"/></svg>'

const GOOGLE_MARK_SVG = '<svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.71-1.58 2.68-3.9 2.68-6.62Z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"/><path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.51.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"/></svg>'

const GITHUB_MARK_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 .5A11.5 11.5 0 0 0 .5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2.17c-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.13v3.16c0 .31.21.68.8.56A11.5 11.5 0 0 0 23.5 12 11.5 11.5 0 0 0 12 .5Z"/></svg>'

const EYE_OPEN_SVG = '<svg class="eye-open" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 10s2.9-5 7.8-5 7.8 5 7.8 5-2.9 5-7.8 5-7.8-5-7.8-5Z"/><circle cx="10" cy="10" r="2.4"/></svg>'

const EYE_CLOSED_SVG = '<svg class="eye-closed" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l14 14"/><path d="M8.3 8.4a2.4 2.4 0 0 0 3.3 3.3"/><path d="M5.5 5.8C3.5 7.2 2.2 10 2.2 10s2.9 5 7.8 5c1.5 0 2.9-.4 4-.9"/><path d="M8.7 5.1A8 8 0 0 1 10 5c4.9 0 7.8 5 7.8 5a13.4 13.4 0 0 1-2.1 2.7"/></svg>'

const ORBITAL_CANVAS_SVG = '<svg class="sky-canvas" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true"><defs><radialGradient id="lunarAura" cx="50%" cy="18%" r="58%"><stop offset="0%" stop-color="var(--aura-core)" stop-opacity="0.26"/><stop offset="46%" stop-color="var(--aura-mid)" stop-opacity="0.09"/><stop offset="100%" stop-color="var(--aura-mid)" stop-opacity="0"/></radialGradient><linearGradient id="arcStroke" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="var(--orbit)" stop-opacity="0"/><stop offset="45%" stop-color="var(--orbit)" stop-opacity="0.22"/><stop offset="100%" stop-color="var(--orbit)" stop-opacity="0"/></linearGradient></defs><rect width="1440" height="900" fill="url(#lunarAura)"/><g class="orbit-ring orbit-slow"><circle cx="720" cy="430" r="340" stroke="url(#arcStroke)" stroke-width="1"/><circle cx="720" cy="90" r="2.5" fill="var(--orbit-dot)"/></g><g class="orbit-ring orbit-reverse"><circle cx="720" cy="430" r="510" stroke="var(--orbit)" stroke-opacity="0.09" stroke-width="1" stroke-dasharray="2 10"/><circle cx="1162" cy="175" r="2" fill="var(--orbit-dot)" fill-opacity="0.7"/></g><path d="M0 640Q720 480 1440 640" stroke="var(--orbit)" stroke-opacity="0.07" stroke-width="1"/><line x1="720" y1="0" x2="720" y2="900" stroke="var(--orbit)" stroke-opacity="0.04" stroke-width="1"/></svg>'

const STANDALONE_STYLE = `
  :root {
    color-scheme: dark;
    --bg: #09090b;
    --card: rgba(17, 17, 21, 0.88);
    --card-solid: #111115;
    --card-border: rgba(255, 255, 255, 0.12);
    --card-highlight: rgba(255, 255, 255, 0.09);
    --surface: #18181b;
    --surface-hover: #222228;
    --surface-border: rgba(255, 255, 255, 0.11);
    --ink: #fafafa;
    --ink-2: #a1a1aa;
    --ink-3: #71717a;
    --primary-bg: #fafafa;
    --primary-hover: #e4e4e7;
    --primary-ink: #09090b;
    --focus: rgba(196, 181, 253, 0.55);
    --aura-core: #a78bfa;
    --aura-mid: #6366f1;
    --orbit: #e4e4e7;
    --orbit-dot: #c4b5fd;
    --danger-bg: rgba(239, 68, 68, 0.12);
    --danger-border: rgba(248, 113, 113, 0.28);
    --danger-ink: #fca5a5;
    --notice-bg: rgba(167, 139, 250, 0.10);
    --notice-border: rgba(167, 139, 250, 0.26);
    --notice-ink: #ddd6fe;
    --shadow: 0 32px 72px -20px rgba(0, 0, 0, 0.72), 0 0 0 1px var(--card-border), inset 0 1px 0 var(--card-highlight);
  }
  @media (prefers-color-scheme: light) {
    :root:not([data-theme="dark"]) {
      color-scheme: light;
      --bg: #ffffff;
      --card: rgba(255, 255, 255, 0.92);
      --card-solid: #ffffff;
      --card-border: rgba(9, 9, 11, 0.10);
      --card-highlight: rgba(255, 255, 255, 0.9);
      --surface: #f4f4f5;
      --surface-hover: #eaeaee;
      --surface-border: rgba(9, 9, 11, 0.12);
      --ink: #09090b;
      --ink-2: #52525b;
      --ink-3: #71717a;
      --primary-bg: #09090b;
      --primary-hover: #27272a;
      --primary-ink: #ffffff;
      --focus: rgba(99, 102, 241, 0.35);
      --aura-core: #818cf8;
      --aura-mid: #a78bfa;
      --orbit: #18181b;
      --orbit-dot: #6366f1;
      --danger-bg: #fef2f2;
      --danger-border: #fecaca;
      --danger-ink: #b91c1c;
      --notice-bg: #f5f3ff;
      --notice-border: #ddd6fe;
      --notice-ink: #4c1d95;
      --shadow: 0 24px 64px -24px rgba(9, 9, 11, 0.14), 0 0 0 1px var(--card-border), inset 0 1px 0 var(--card-highlight);
    }
  }
  :root[data-theme="light"] {
    color-scheme: light;
    --bg: #ffffff;
    --card: rgba(255, 255, 255, 0.92);
    --card-solid: #ffffff;
    --card-border: rgba(9, 9, 11, 0.10);
    --card-highlight: rgba(255, 255, 255, 0.9);
    --surface: #f4f4f5;
    --surface-hover: #eaeaee;
    --surface-border: rgba(9, 9, 11, 0.12);
    --ink: #09090b;
    --ink-2: #52525b;
    --ink-3: #71717a;
    --primary-bg: #09090b;
    --primary-hover: #27272a;
    --primary-ink: #ffffff;
    --focus: rgba(99, 102, 241, 0.35);
    --aura-core: #818cf8;
    --aura-mid: #a78bfa;
    --orbit: #18181b;
    --orbit-dot: #6366f1;
    --danger-bg: #fef2f2;
    --danger-border: #fecaca;
    --danger-ink: #b91c1c;
    --notice-bg: #f5f3ff;
    --notice-border: #ddd6fe;
    --notice-ink: #4c1d95;
    --shadow: 0 24px 64px -24px rgba(9, 9, 11, 0.14), 0 0 0 1px var(--card-border), inset 0 1px 0 var(--card-highlight);
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px 16px;
    background: var(--bg);
    color: var(--ink);
    font: 13.5px/1.5 "Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
    position: relative;
    overflow-x: hidden;
  }
  .sky-canvas {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: 0;
  }
  .orbit-ring { transform-origin: 720px 430px; }
  @media (prefers-reduced-motion: no-preference) {
    .orbit-slow { animation: orbit-spin 88s linear infinite; }
    .orbit-reverse { animation: orbit-spin 136s linear infinite reverse; }
    @keyframes orbit-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
  }
  .shell {
    position: relative;
    z-index: 1;
    width: min(100%, 428px);
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  main {
    width: 100%;
    padding: 28px 28px 24px;
    border-radius: 20px;
    background: var(--card);
    backdrop-filter: blur(22px);
    -webkit-backdrop-filter: blur(22px);
    box-shadow: var(--shadow);
  }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 22px;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink);
  }
  .emblem {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    color: var(--ink);
    box-shadow: inset 0 1px 0 var(--card-highlight);
  }
  .lang-switch {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border-radius: 999px;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    gap: 2px;
  }
  .lang-switch a {
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--ink-2);
    text-decoration: none;
    line-height: 18px;
    transition: background 120ms, color 120ms;
  }
  .lang-switch a[aria-current="true"] {
    background: var(--primary-bg);
    color: var(--primary-ink);
  }
  .lang-switch a:hover:not([aria-current="true"]) { color: var(--ink); }
  header.intro { margin-bottom: 18px; }
  h1 {
    margin: 0;
    font-size: 23px;
    line-height: 1.25;
    font-weight: 600;
    letter-spacing: -0.028em;
    color: var(--ink);
  }
  .subtitle {
    margin: 6px 0 0;
    color: var(--ink-2);
    font-size: 13.5px;
    line-height: 1.5;
  }
  .banner {
    margin: 0 0 16px;
    padding: 10px 12px;
    border-radius: 10px;
    font-size: 12.5px;
    line-height: 1.45;
  }
  .banner.error {
    background: var(--danger-bg);
    border: 1px solid var(--danger-border);
    color: var(--danger-ink);
  }
  .banner.notice {
    background: var(--notice-bg);
    border: 1px solid var(--notice-border);
    color: var(--notice-ink);
  }
  .oauth-stack {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .oauth-form { margin: 0; }
  .btn {
    width: 100%;
    height: 40px;
    padding: 0 14px;
    border-radius: 10px;
    border: 1px solid transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    font: inherit;
    font-size: 13.5px;
    font-weight: 500;
    cursor: pointer;
    transition: background 120ms, border-color 120ms, transform 80ms, opacity 120ms;
  }
  .btn:active { transform: translateY(0.5px); }
  .btn:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .btn-primary {
    background: var(--primary-bg);
    color: var(--primary-ink);
    font-weight: 600;
  }
  .btn-primary:hover { background: var(--primary-hover); }
  .btn-provider {
    background: var(--surface);
    color: var(--ink);
    border-color: var(--surface-border);
    font-size: 13px;
  }
  .btn-provider:hover { background: var(--surface-hover); }
  .btn-ghost {
    height: 34px;
    background: transparent;
    color: var(--ink-2);
    border-color: transparent;
    font-size: 12.5px;
  }
  .btn-ghost:hover { color: var(--ink); background: var(--surface); }
  .oauth-setup-toggle {
    margin-top: 8px;
    width: 100%;
    background: transparent;
    border: 0;
    padding: 4px 0;
    color: var(--ink-3);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    text-align: center;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .oauth-setup-toggle:hover { color: var(--ink-2); }
  .oauth-panel {
    margin-top: 12px;
    padding: 14px;
    border-radius: 12px;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .oauth-panel[hidden] { display: none; }
  .oauth-panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .oauth-panel-title {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }
  .oauth-panel-close {
    background: transparent;
    border: 0;
    padding: 2px 6px;
    border-radius: 6px;
    color: var(--ink-2);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .oauth-panel-close:hover { background: var(--surface-hover); color: var(--ink); }
  .oauth-provider-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  .oauth-provider-tab {
    height: 32px;
    border-radius: 8px;
    border: 1px solid var(--surface-border);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .oauth-provider-tab[aria-pressed="true"] {
    background: var(--primary-bg);
    color: var(--primary-ink);
    border-color: transparent;
  }
  .callback-box {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    border-radius: 8px;
    background: var(--card-solid);
    border: 1px solid var(--surface-border);
  }
  .callback-code {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font: 11.5px/1.4 ui-monospace, "SF Mono", Menlo, Consolas, monospace;
    color: var(--ink-2);
  }
  .copy-btn {
    flex: none;
    height: 26px;
    padding: 0 9px;
    border-radius: 6px;
    border: 1px solid var(--surface-border);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
  }
  .copy-btn:hover { background: var(--surface-hover); }
  .divider {
    margin: 18px 0;
    display: flex;
    align-items: center;
    gap: 12px;
    color: var(--ink-3);
    font-size: 11.5px;
    letter-spacing: 0.02em;
  }
  .divider::before, .divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background: var(--surface-border);
  }
  .mode-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    padding: 3px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    margin-bottom: 16px;
  }
  .mode-tab {
    height: 32px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background 120ms, color 120ms;
  }
  .mode-tab[aria-selected="true"] {
    background: var(--primary-bg);
    color: var(--primary-ink);
    font-weight: 600;
  }
  .auth-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin: 0;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .field[hidden] { display: none; }
  .field-label {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .input-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  input[type="email"], input[type="password"], input[type="text"], select {
    width: 100%;
    height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    border: 1px solid var(--surface-border);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    font-size: 13.5px;
    transition: border-color 120ms, box-shadow 120ms, background 120ms;
  }
  .input-wrap input { padding-right: 40px; }
  input:hover, select:hover { background: var(--surface-hover); }
  input:focus, select:focus {
    outline: none;
    border-color: var(--focus);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--focus) 36%, transparent);
    background: var(--card-solid);
  }
  .eye-btn {
    position: absolute;
    right: 6px;
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--ink-3);
    display: grid;
    place-items: center;
    cursor: pointer;
  }
  .eye-btn:hover { color: var(--ink); background: var(--surface-hover); }
  .eye-btn .eye-closed { display: none; }
  .eye-btn[aria-pressed="true"] .eye-open { display: none; }
  .eye-btn[aria-pressed="true"] .eye-closed { display: block; }
  .field-hint {
    margin: 0;
    font-size: 11.5px;
    color: var(--ink-3);
  }
  .client-error { margin: 0; }
  .client-error[hidden] { display: none; }
  details.token-disclosure {
    margin-top: 6px;
    padding-top: 10px;
    border-top: 1px solid var(--surface-border);
  }
  details.token-disclosure summary {
    cursor: pointer;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-2);
    list-style: none;
  }
  details.token-disclosure summary::-webkit-details-marker { display: none; }
  details.token-disclosure form {
    margin-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .cancel-form { margin: 12px 0 0; }
  footer.security-footer {
    text-align: center;
    font: 11.5px/1.5 ui-monospace, "SF Mono", Menlo, Consolas, monospace;
    color: var(--ink-3);
    letter-spacing: 0.01em;
    padding: 0 8px;
  }
  @media (max-width: 420px) {
    main { padding: 22px 18px 20px; }
    .oauth-stack { grid-template-columns: 1fr; }
  }
`

interface AuthorizeCopy {
  readonly titleLogin: string
  readonly titleRegister: string
  readonly subtitleLogin: string
  readonly subtitleRegister: string
  readonly tabLogin: string
  readonly tabRegister: string
  readonly continueGoogle: string
  readonly continueGitHub: string
  readonly configureOAuthLink: string
  readonly oauthPanelTitleGoogle: string
  readonly oauthPanelTitleGitHub: string
  readonly oauthNoticeGoogle: string
  readonly oauthNoticeGitHub: string
  readonly callbackLabel: string
  readonly copyLabel: string
  readonly copiedLabel: string
  readonly clientIdLabel: string
  readonly clientIdPlaceholder: string
  readonly clientSecretLabelGoogle: string
  readonly clientSecretLabelGitHub: string
  readonly clientSecretPlaceholder: string
  readonly saveOAuthGoogle: string
  readonly saveOAuthGitHub: string
  readonly closePanel: string
  readonly divider: string
  readonly nameLabel: string
  readonly namePlaceholder: string
  readonly emailLabel: string
  readonly passwordLabel: string
  readonly confirmPasswordLabel: string
  readonly passwordHint: string
  readonly submitLogin: string
  readonly submitRegister: string
  readonly showPassword: string
  readonly hidePassword: string
  readonly tokenSummary: string
  readonly providerLabel: string
  readonly tokenLabel: string
  readonly tokenSubmit: string
  readonly cancelLabel: string
  readonly securityFooter: string
  readonly invalidEmail: string
  readonly shortPassword: string
  readonly mismatchPassword: string
  readonly missingPassword: string
}

function authorizeCopy(zh: boolean): AuthorizeCopy {
  if (zh) {
    return {
      titleLogin: '登录 Cantilune',
      titleRegister: '创建 Cantilune 账号',
      subtitleLogin: '使用经过密码校验的本地凭证或 OAuth 2.0 登录。',
      subtitleRegister: '在本地安全创建账号，密码使用加盐 scrypt 摘要存储。',
      tabLogin: '登录',
      tabRegister: '注册',
      continueGoogle: '使用 Google 继续',
      continueGitHub: '使用 GitHub 继续',
      configureOAuthLink: '配置 Google / GitHub OAuth Client ID',
      oauthPanelTitleGoogle: '配置 Google OAuth 2.0',
      oauthPanelTitleGitHub: '配置 GitHub OAuth 2.0',
      oauthNoticeGoogle: '当前本地实例尚未配置 Google OAuth Client ID。请先在 Google Cloud Console 注册下方回调地址，保存后即可真实跳转至 Google 授权。',
      oauthNoticeGitHub: '当前本地实例尚未配置 GitHub OAuth 应用凭证。请先在 GitHub OAuth Apps 注册下方回调地址并填写 Client ID 与 Client Secret，保存后即可真实跳转至 GitHub 授权。',
      callbackLabel: '授权回调地址 (redirect_uri)',
      copyLabel: '复制',
      copiedLabel: '已复制',
      clientIdLabel: 'Client ID',
      clientIdPlaceholder: '粘贴 OAuth Client ID',
      clientSecretLabelGoogle: 'Client Secret（Google PKCE 可选）',
      clientSecretLabelGitHub: 'Client Secret（GitHub 授权码交换必需）',
      clientSecretPlaceholder: '粘贴 OAuth Client Secret',
      saveOAuthGoogle: '保存并前往 Google 授权',
      saveOAuthGitHub: '保存并前往 GitHub 授权',
      closePanel: '收起',
      divider: '或使用邮箱密码',
      nameLabel: '显示名称（可选）',
      namePlaceholder: '你的名字',
      emailLabel: '邮箱',
      passwordLabel: '密码',
      confirmPasswordLabel: '确认密码',
      passwordHint: '至少 8 个字符，最多 128 个字符。',
      submitLogin: '登录',
      submitRegister: '创建账号',
      showPassword: '显示密码',
      hidePassword: '隐藏密码',
      tokenSummary: '或使用实时验证的访问令牌登录',
      providerLabel: '提供方',
      tokenLabel: '访问令牌',
      tokenSubmit: '验证并登录',
      cancelLabel: '取消并返回',
      securityFooter: 'PKCE S256 · scrypt 密码校验 · 本地优先凭证',
      invalidEmail: '请输入有效的邮箱地址。',
      shortPassword: '密码长度需为 8 至 128 个字符。',
      mismatchPassword: '两次输入的密码不一致。',
      missingPassword: '请输入密码。',
    }
  }
  return {
    titleLogin: 'Sign in to Cantilune',
    titleRegister: 'Create your Cantilune account',
    subtitleLogin: 'Continue with verified local credentials or authentic OAuth 2.0.',
    subtitleRegister: 'Create a local-first account protected with salted scrypt verification.',
    tabLogin: 'Sign in',
    tabRegister: 'Create account',
    continueGoogle: 'Continue with Google',
    continueGitHub: 'Continue with GitHub',
    configureOAuthLink: 'Configure Google / GitHub OAuth Client ID',
    oauthPanelTitleGoogle: 'Configure Google OAuth 2.0',
    oauthPanelTitleGitHub: 'Configure GitHub OAuth 2.0',
    oauthNoticeGoogle: 'Google OAuth is not configured on this local instance yet. Register the callback URL below in Google Cloud Console and save your Client ID to redirect directly to Google.',
    oauthNoticeGitHub: 'GitHub OAuth is not configured on this local instance yet. Register the callback URL below in GitHub OAuth Apps and save your Client ID and Client Secret to redirect directly to GitHub.',
    callbackLabel: 'Redirect URI (redirect_uri)',
    copyLabel: 'Copy',
    copiedLabel: 'Copied',
    clientIdLabel: 'Client ID',
    clientIdPlaceholder: 'Paste your OAuth Client ID',
    clientSecretLabelGoogle: 'Client Secret (optional for Google PKCE)',
    clientSecretLabelGitHub: 'Client Secret (required for GitHub code exchange)',
    clientSecretPlaceholder: 'Paste your OAuth Client Secret',
    saveOAuthGoogle: 'Save & continue with Google',
    saveOAuthGitHub: 'Save & continue with GitHub',
    closePanel: 'Close',
    divider: 'or continue with email',
    nameLabel: 'Display name (optional)',
    namePlaceholder: 'Your name',
    emailLabel: 'Email',
    passwordLabel: 'Password',
    confirmPasswordLabel: 'Confirm password',
    passwordHint: 'Use 8–128 characters.',
    submitLogin: 'Sign in',
    submitRegister: 'Create account',
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    tokenSummary: 'Or verify with a live access token',
    providerLabel: 'Provider',
    tokenLabel: 'Access token',
    tokenSubmit: 'Verify & sign in',
    cancelLabel: 'Cancel',
    securityFooter: 'PKCE S256 · scrypt verified · Local-first credentials',
    invalidEmail: 'Enter a valid email address.',
    shortPassword: 'Password must be between 8 and 128 characters.',
    mismatchPassword: 'Passwords do not match.',
    missingPassword: 'Enter your password.',
  }
}

function buildInlineScript(copy: AuthorizeCopy, providers: StandaloneAuthorizePageOptions['providers']): string {
  const config = JSON.stringify({
    googleReady: providers.google.redirectReady,
    githubReady: providers.github.redirectReady,
    googleClientId: providers.google.clientId ?? '',
    githubClientId: providers.github.clientId ?? '',
    copy: {
      titleLogin: copy.titleLogin,
      titleRegister: copy.titleRegister,
      subtitleLogin: copy.subtitleLogin,
      subtitleRegister: copy.subtitleRegister,
      submitLogin: copy.submitLogin,
      submitRegister: copy.submitRegister,
      oauthPanelTitleGoogle: copy.oauthPanelTitleGoogle,
      oauthPanelTitleGitHub: copy.oauthPanelTitleGitHub,
      oauthNoticeGoogle: copy.oauthNoticeGoogle,
      oauthNoticeGitHub: copy.oauthNoticeGitHub,
      clientSecretLabelGoogle: copy.clientSecretLabelGoogle,
      clientSecretLabelGitHub: copy.clientSecretLabelGitHub,
      saveOAuthGoogle: copy.saveOAuthGoogle,
      saveOAuthGitHub: copy.saveOAuthGitHub,
      showPassword: copy.showPassword,
      hidePassword: copy.hidePassword,
      copyLabel: copy.copyLabel,
      copiedLabel: copy.copiedLabel,
      invalidEmail: copy.invalidEmail,
      shortPassword: copy.shortPassword,
      mismatchPassword: copy.mismatchPassword,
      missingPassword: copy.missingPassword,
    },
  }).replace(/</g, '\\u003c')

  return `(() => {
  const cfg = ${config};
  const emailPattern = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
  const heading = document.getElementById('page-heading');
  const subtitle = document.getElementById('page-subtitle');
  const form = document.getElementById('credentials-form');
  const actionInput = document.getElementById('auth-action');
  const submitBtn = document.getElementById('credentials-submit');
  const emailInput = document.getElementById('email-input');
  const passwordInput = document.getElementById('password-input');
  const confirmInput = document.getElementById('confirm-password-input');
  const nameField = document.getElementById('name-field');
  const confirmField = document.getElementById('confirm-field');
  const passwordHint = document.getElementById('password-hint');
  const clientError = document.getElementById('client-error');
  const tabs = document.querySelectorAll('[data-mode-tab]');
  const oauthPanel = document.getElementById('oauth-setup-panel');
  const oauthTitle = document.getElementById('oauth-panel-title');
  const oauthNotice = document.getElementById('oauth-panel-notice');
  const oauthProviderInput = document.getElementById('oauth-provider-input');
  const oauthClientIdInput = document.getElementById('oauth-client-id-input');
  const oauthSecretLabel = document.getElementById('oauth-secret-label');
  const oauthSecretInput = document.getElementById('oauth-client-secret-input');
  const oauthSaveBtn = document.getElementById('oauth-save-btn');
  const oauthTabs = document.querySelectorAll('[data-oauth-tab]');
  const copyBtn = document.getElementById('copy-callback-btn');
  const callbackCode = document.getElementById('callback-url-code');

  const showError = (msg) => {
    if (!clientError) return;
    if (!msg) { clientError.hidden = true; clientError.textContent = ''; return; }
    clientError.textContent = msg;
    clientError.hidden = false;
  };

  const setMode = (mode) => {
    const isRegister = mode === 'register';
    if (actionInput) actionInput.value = isRegister ? 'register' : 'login';
    if (heading) heading.textContent = isRegister ? cfg.copy.titleRegister : cfg.copy.titleLogin;
    if (subtitle) subtitle.textContent = isRegister ? cfg.copy.subtitleRegister : cfg.copy.subtitleLogin;
    if (submitBtn) submitBtn.textContent = isRegister ? cfg.copy.submitRegister : cfg.copy.submitLogin;
    if (nameField) nameField.hidden = !isRegister;
    if (confirmField) confirmField.hidden = !isRegister;
    if (passwordHint) passwordHint.hidden = !isRegister;
    if (passwordInput) passwordInput.autocomplete = isRegister ? 'new-password' : 'current-password';
    if (confirmInput) confirmInput.required = isRegister;
    tabs.forEach((tab) => {
      tab.setAttribute('aria-selected', tab.getAttribute('data-mode-tab') === mode ? 'true' : 'false');
    });
    showError('');
  };

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const mode = tab.getAttribute('data-mode-tab');
      if (mode === 'login' || mode === 'register') setMode(mode);
    });
  });

  const openOAuthSetup = (provider) => {
    if (!oauthPanel) return;
    const isGitHub = provider === 'github';
    oauthPanel.hidden = false;
    if (oauthProviderInput) oauthProviderInput.value = provider;
    if (oauthTitle) oauthTitle.textContent = isGitHub ? cfg.copy.oauthPanelTitleGitHub : cfg.copy.oauthPanelTitleGoogle;
    if (oauthNotice) {
      oauthNotice.textContent = isGitHub ? cfg.copy.oauthNoticeGitHub : cfg.copy.oauthNoticeGoogle;
      oauthNotice.hidden = false;
    }
    if (oauthSecretLabel) oauthSecretLabel.textContent = isGitHub ? cfg.copy.clientSecretLabelGitHub : cfg.copy.clientSecretLabelGoogle;
    if (oauthSecretInput) oauthSecretInput.required = isGitHub;
    if (oauthSaveBtn) oauthSaveBtn.textContent = isGitHub ? cfg.copy.saveOAuthGitHub : cfg.copy.saveOAuthGoogle;
    if (oauthClientIdInput && !oauthClientIdInput.value) {
      oauthClientIdInput.value = isGitHub ? cfg.githubClientId : cfg.googleClientId;
    }
    oauthTabs.forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-oauth-tab') === provider ? 'true' : 'false');
    });
    oauthClientIdInput?.focus();
  };

  document.querySelectorAll('[data-oauth-trigger]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      const provider = btn.getAttribute('data-oauth-trigger');
      const ready = provider === 'google' ? cfg.googleReady : cfg.githubReady;
      if (!ready && (provider === 'google' || provider === 'github')) {
        event.preventDefault();
        openOAuthSetup(provider);
      }
    });
  });

  oauthTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const provider = btn.getAttribute('data-oauth-tab');
      if (provider === 'google' || provider === 'github') {
        if (oauthClientIdInput) oauthClientIdInput.value = '';
        openOAuthSetup(provider);
      }
    });
  });

  document.getElementById('oauth-setup-open')?.addEventListener('click', () => {
    openOAuthSetup('google');
  });

  document.getElementById('oauth-panel-close')?.addEventListener('click', () => {
    if (oauthPanel) oauthPanel.hidden = true;
  });

  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const target = targetId ? document.getElementById(targetId) : null;
      if (!target) return;
      const reveal = target.type === 'password';
      target.type = reveal ? 'text' : 'password';
      btn.setAttribute('aria-pressed', reveal ? 'true' : 'false');
      btn.setAttribute('aria-label', reveal ? cfg.copy.hidePassword : cfg.copy.showPassword);
    });
  });

  copyBtn?.addEventListener('click', async () => {
    const text = callbackCode?.textContent ?? '';
    if (!text || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = cfg.copy.copiedLabel;
      setTimeout(() => { copyBtn.textContent = cfg.copy.copyLabel; }, 1800);
    } catch {
      // Clipboard access can be denied on non-secure contexts.
    }
  });

  form?.addEventListener('submit', (event) => {
    const mode = actionInput?.value === 'register' ? 'register' : 'login';
    const address = (emailInput?.value ?? '').trim();
    const pwd = passwordInput?.value ?? '';
    if (!emailPattern.test(address) || address.length > 320) {
      event.preventDefault();
      showError(cfg.copy.invalidEmail);
      emailInput?.focus();
      return;
    }
    if (mode === 'register') {
      if (pwd.length < 8 || pwd.length > 128) {
        event.preventDefault();
        showError(cfg.copy.shortPassword);
        passwordInput?.focus();
        return;
      }
      if (pwd !== (confirmInput?.value ?? '')) {
        event.preventDefault();
        showError(cfg.copy.mismatchPassword);
        confirmInput?.focus();
        return;
      }
    } else if (pwd.length === 0) {
      event.preventDefault();
      showError(cfg.copy.missingPassword);
      passwordInput?.focus();
      return;
    }
    showError('');
  });
})();`
}

/**
 * Render the first-party Cantilune browser sign-in and account registration page for standalone PKCE auth.
 * @param options - locale, state, nonces, theme override, OAuth readiness, callback URL, and optional feedback.
 * @returns complete HTML document with strict CSP nonces.
 */
export function renderStandaloneAuthorizePage(options: StandaloneAuthorizePageOptions): string {
  const zh = options.locale === 'zh_CN'
  const copy = authorizeCopy(zh)
  const mode = options.mode ?? 'login'
  const isRegister = mode === 'register'
  const themeAttr = options.theme !== undefined ? ` data-theme="${options.theme}"` : ''
  const langValue = zh ? 'zh' : 'en'
  const setupProvider = options.oauthSetupProvider
  const setupOpen = setupProvider !== undefined
  const activeSetupProvider: 'google' | 'github' = setupProvider ?? 'google'
  const isGitHubSetup = activeSetupProvider === 'github'
  const prefillClientId = options.oauthClientId
    ?? (isGitHubSetup ? options.providers.github.clientId : options.providers.google.clientId)
    ?? ''

  const hiddenTheme = options.theme !== undefined
    ? `<input type="hidden" name="theme" value="${options.theme}">`
    : ''
  const hiddenFields = `<input type="hidden" name="state" value="${escapeHtml(options.state)}"><input type="hidden" name="nonce" value="${escapeHtml(options.nonce)}"><input type="hidden" name="lang" value="${langValue}">${hiddenTheme}`

  const enHref = options.languageUrls?.en ?? '?lang=en'
  const zhHref = options.languageUrls?.zh ?? '?lang=zh'
  const langToggle = `<nav class="lang-switch" aria-label="Language"><a href="${escapeHtml(enHref)}"${zh ? '' : ' aria-current="true"'}>EN</a><a href="${escapeHtml(zhHref)}"${zh ? ' aria-current="true"' : ''}>中文</a></nav>`

  const errorBanner = options.error !== undefined && options.error !== ''
    ? `<p class="banner error" role="alert">${escapeHtml(options.error)}</p>`
    : ''

  const oauthNoticeText = options.oauthNotice
    ?? (isGitHubSetup ? copy.oauthNoticeGitHub : copy.oauthNoticeGoogle)

  const oauthPanel = `<section id="oauth-setup-panel" class="oauth-panel"${setupOpen ? '' : ' hidden'}>
    <div class="oauth-panel-head">
      <h2 id="oauth-panel-title" class="oauth-panel-title">${escapeHtml(isGitHubSetup ? copy.oauthPanelTitleGitHub : copy.oauthPanelTitleGoogle)}</h2>
      <button id="oauth-panel-close" type="button" class="oauth-panel-close">${escapeHtml(copy.closePanel)}</button>
    </div>
    <div class="oauth-provider-tabs" role="group" aria-label="OAuth provider">
      <button type="button" class="oauth-provider-tab" data-oauth-tab="google" aria-pressed="${!isGitHubSetup}">${GOOGLE_MARK_SVG}<span>Google</span></button>
      <button type="button" class="oauth-provider-tab" data-oauth-tab="github" aria-pressed="${isGitHubSetup}">${GITHUB_MARK_SVG}<span>GitHub</span></button>
    </div>
    <p id="oauth-panel-notice" class="banner notice" role="status">${escapeHtml(oauthNoticeText)}</p>
    <div class="field">
      <span class="field-label">${escapeHtml(copy.callbackLabel)}</span>
      <div class="callback-box">
        <code id="callback-url-code" class="callback-code">${escapeHtml(options.callbackUrl)}</code>
        <button id="copy-callback-btn" type="button" class="copy-btn">${escapeHtml(copy.copyLabel)}</button>
      </div>
    </div>
    <form class="auth-form" method="post" action="/auth/complete">
      ${hiddenFields}
      <input type="hidden" name="action" value="configure-oauth">
      <input id="oauth-provider-input" type="hidden" name="provider" value="${activeSetupProvider}">
      <label class="field">
        <span class="field-label">${escapeHtml(copy.clientIdLabel)}</span>
        <input id="oauth-client-id-input" type="text" name="client_id" required autocomplete="off" placeholder="${escapeHtml(copy.clientIdPlaceholder)}" value="${escapeHtml(prefillClientId)}">
      </label>
      <label class="field">
        <span id="oauth-secret-label" class="field-label">${escapeHtml(isGitHubSetup ? copy.clientSecretLabelGitHub : copy.clientSecretLabelGoogle)}</span>
        <input id="oauth-client-secret-input" type="password" name="client_secret" autocomplete="off"${isGitHubSetup ? ' required' : ''} placeholder="${escapeHtml(copy.clientSecretPlaceholder)}">
      </label>
      <button id="oauth-save-btn" type="submit" class="btn btn-primary">${escapeHtml(isGitHubSetup ? copy.saveOAuthGitHub : copy.saveOAuthGoogle)}</button>
    </form>
    <details class="token-disclosure">
      <summary>${escapeHtml(copy.tokenSummary)}</summary>
      <form method="post" action="/auth/complete">
        ${hiddenFields}
        <input type="hidden" name="action" value="token">
        <label class="field">
          <span class="field-label">${escapeHtml(copy.providerLabel)}</span>
          <select name="provider"><option value="google">Google</option><option value="github">GitHub</option></select>
        </label>
        <label class="field">
          <span class="field-label">${escapeHtml(copy.tokenLabel)}</span>
          <input type="password" name="token" required autocomplete="off">
        </label>
        <button type="submit" class="btn btn-provider">${escapeHtml(copy.tokenSubmit)}</button>
      </form>
    </details>
  </section>`

  const inlineScript = buildInlineScript(copy, options.providers)

  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}"${themeAttr}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="${options.theme ?? 'dark light'}">
  <title>${escapeHtml(isRegister ? copy.titleRegister : copy.titleLogin)}</title>
  <style nonce="${escapeHtml(options.cspNonce)}">${STANDALONE_STYLE}</style>
</head>
<body>
  ${ORBITAL_CANVAS_SVG}
  <div class="shell">
    <main>
      <div class="topbar">
        <div class="brand"><span class="emblem">${CANTILUNE_CRESCENT_SVG}</span><span>Cantilune</span></div>
        ${langToggle}
      </div>
      <header class="intro">
        <h1 id="page-heading">${escapeHtml(isRegister ? copy.titleRegister : copy.titleLogin)}</h1>
        <p id="page-subtitle" class="subtitle">${escapeHtml(isRegister ? copy.subtitleRegister : copy.subtitleLogin)}</p>
      </header>
      ${errorBanner}
      <div class="oauth-stack">
        <form class="oauth-form" method="post" action="/auth/complete">
          ${hiddenFields}
          <input type="hidden" name="action" value="oauth">
          <input type="hidden" name="provider" value="google">
          <button type="submit" class="btn btn-provider" data-oauth-trigger="google" data-oauth-configured="${options.providers.google.redirectReady}">${GOOGLE_MARK_SVG}<span>${escapeHtml(copy.continueGoogle)}</span></button>
        </form>
        <form class="oauth-form" method="post" action="/auth/complete">
          ${hiddenFields}
          <input type="hidden" name="action" value="oauth">
          <input type="hidden" name="provider" value="github">
          <button type="submit" class="btn btn-provider" data-oauth-trigger="github" data-oauth-configured="${options.providers.github.redirectReady}">${GITHUB_MARK_SVG}<span>${escapeHtml(copy.continueGitHub)}</span></button>
        </form>
      </div>
      <button id="oauth-setup-open" type="button" class="oauth-setup-toggle">${escapeHtml(copy.configureOAuthLink)}</button>
      ${oauthPanel}
      <div class="divider"><span>${escapeHtml(copy.divider)}</span></div>
      <div class="mode-tabs" role="tablist" aria-label="Authentication mode">
        <button type="button" role="tab" class="mode-tab" data-mode-tab="login" aria-selected="${!isRegister}">${escapeHtml(copy.tabLogin)}</button>
        <button type="button" role="tab" class="mode-tab" data-mode-tab="register" aria-selected="${isRegister}">${escapeHtml(copy.tabRegister)}</button>
      </div>
      <form id="credentials-form" class="auth-form" method="post" action="/auth/complete" novalidate>
        ${hiddenFields}
        <input id="auth-action" type="hidden" name="action" value="${isRegister ? 'register' : 'login'}">
        <label id="name-field" class="field"${isRegister ? '' : ' hidden'}>
          <span class="field-label">${escapeHtml(copy.nameLabel)}</span>
          <input type="text" name="name" autocomplete="name" maxlength="200" placeholder="${escapeHtml(copy.namePlaceholder)}" value="${escapeHtml(options.name ?? '')}">
        </label>
        <label class="field">
          <span class="field-label">${escapeHtml(copy.emailLabel)}</span>
          <input id="email-input" type="email" name="email" required autocomplete="email" placeholder="you@example.com" value="${escapeHtml(options.email ?? '')}">
        </label>
        <label class="field">
          <span class="field-label">${escapeHtml(copy.passwordLabel)}</span>
          <span class="input-wrap">
            <input id="password-input" type="password" name="password" required autocomplete="${isRegister ? 'new-password' : 'current-password'}" minlength="8" maxlength="128">
            <button type="button" class="eye-btn" data-toggle-password="password-input" aria-pressed="false" aria-label="${escapeHtml(copy.showPassword)}">${EYE_OPEN_SVG}${EYE_CLOSED_SVG}</button>
          </span>
          <p id="password-hint" class="field-hint"${isRegister ? '' : ' hidden'}>${escapeHtml(copy.passwordHint)}</p>
        </label>
        <label id="confirm-field" class="field"${isRegister ? '' : ' hidden'}>
          <span class="field-label">${escapeHtml(copy.confirmPasswordLabel)}</span>
          <span class="input-wrap">
            <input id="confirm-password-input" type="password" name="confirm_password"${isRegister ? ' required' : ''} autocomplete="new-password" minlength="8" maxlength="128">
            <button type="button" class="eye-btn" data-toggle-password="confirm-password-input" aria-pressed="false" aria-label="${escapeHtml(copy.showPassword)}">${EYE_OPEN_SVG}${EYE_CLOSED_SVG}</button>
          </span>
        </label>
        <p id="client-error" class="banner error client-error" role="alert" hidden></p>
        <button id="credentials-submit" type="submit" class="btn btn-primary">${escapeHtml(isRegister ? copy.submitRegister : copy.submitLogin)}</button>
      </form>
      <form class="cancel-form" method="post" action="/auth/complete">
        ${hiddenFields}
        <input type="hidden" name="action" value="cancel">
        <button type="submit" class="btn btn-ghost">${escapeHtml(copy.cancelLabel)}</button>
      </form>
    </main>
    <footer class="security-footer">${escapeHtml(copy.securityFooter)}</footer>
  </div>
  <script nonce="${escapeHtml(options.cspNonce)}">${inlineScript}</script>
</body>
</html>`
}
