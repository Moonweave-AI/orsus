/**
 * Password, OTP/2FA, WebAuthn, and SSO sign-in surface detection over CDP DOM and Accessibility
 * inspection, without ever reading or logging typed credential values.
 * @module @moonweaveai/orsus-experimental-browser-use-electron-tab/signin-handoff
 */

import type { ElectronTabBounds, ElectronTabBridge } from './bridge.ts'

/** Category of authentication surface detected in an agent browser tab. */
export type AuthSurfaceKind = 'password' | 'otp' | 'webauthn' | 'sso'

/** Read-only structural DOM facts inspected to detect an authentication surface (never includes `.value`). */
export interface DomAuthMetadata {
  /** Active page origin (`https://accounts.example.com`) when available. */
  readonly origin?: string | undefined
  /** Active page pathname (`/login`, `/oauth/authorize`, etc.) when available. */
  readonly pathname?: string | undefined
  /** Focused element's lowercased tag name (`input`, `button`, etc.). */
  readonly activeTag?: string | undefined
  /** Focused input's lowercased `type` attribute (`password`, `text`, `tel`, etc.). */
  readonly activeType?: string | undefined
  /** Focused element's lowercased `autocomplete` attribute. */
  readonly activeAutocomplete?: string | undefined
  /** Focused element's lowercased `inputmode` attribute. */
  readonly activeInputMode?: string | undefined
  /** Focused element's `name`, `id`, `placeholder`, or `aria-label` (structural field hint only, never value). */
  readonly activeFieldHint?: string | undefined
  /** Whether the document currently renders a visible `input[type="password"]` or password autocomplete field. */
  readonly hasVisiblePasswordInput?: boolean | undefined
  /** Whether the document exposes WebAuthn / passkey sign-in cues. */
  readonly hasWebAuthnCue?: boolean | undefined
  /** Whether the document exposes a visible OTP / 2FA verification input. */
  readonly hasOtpCue?: boolean | undefined
  /** Whether the document looks like an SSO / OAuth / SAML identity-provider sign-in form. */
  readonly hasSsoCue?: boolean | undefined
}

/** Minimal Accessibility tree node shape returned by CDP `Accessibility.getFullAXTree`. */
export interface AxNodeLike {
  readonly role?: { readonly value?: unknown } | undefined
  readonly name?: { readonly value?: unknown } | undefined
  readonly description?: { readonly value?: unknown } | undefined
  readonly properties?: readonly { readonly name?: unknown; readonly value?: { readonly value?: unknown } }[] | undefined
}

/** Result of inspecting a browser tab for an authentication surface; guaranteed free of secrets. */
export interface AuthSurfaceDetection {
  /** `true` when the page or focused control is a password, OTP/2FA, WebAuthn, or SSO surface. */
  readonly detected: boolean
  /** Detected authentication category when `detected === true`. */
  readonly kind?: AuthSurfaceKind | undefined
  /** Page origin (`https://...`) when known. */
  readonly siteOrigin?: string | undefined
  /** Non-sensitive structural reason (`input[type=password]`, `autocomplete=current-password`, `ax:protected`, etc.). */
  readonly cue?: string | undefined
}

/** Live sign-in handoff state for one agent browser tab. */
export interface AgentTabSignInHandoffState {
  /** Whether human sign-in handoff is currently active and locking out agent CDP input. */
  readonly active: boolean
  /** Logical Electron tab identifier. */
  readonly tabId: string
  /** Owning Session identifier. */
  readonly sessionId: string
  /** Active `computer/takeover` identifier while `active === true`. */
  readonly takeoverId?: string | undefined
  /** Detected authentication kind when known. */
  readonly kind?: AuthSurfaceKind | undefined
  /** Site origin prompting sign-in when known. */
  readonly siteOrigin?: string | undefined
  /** Non-sensitive structural cue that triggered sign-in handoff. */
  readonly cue?: string | undefined
  /** Epoch milliseconds when sign-in handoff started. */
  readonly startedAt?: number | undefined
  /** Whether the live `WebContentsView` is currently reparented into the primary Electron dock window. */
  readonly reparentedToDock: boolean
}

/** Options accepted when initiating human sign-in handoff on an agent browser tab. */
export interface BeginSignInHandoffOptions {
  /** Optional pre-computed detection metadata. */
  readonly detection?: AuthSurfaceDetection | undefined
  /** Optional primary-window dock bounds into which the live `WebContentsView` should be reparented. */
  readonly bounds?: ElectronTabBounds | undefined
  /** Optional cancellation signal for reparenting. */
  readonly signal?: AbortSignal | undefined
}

/** Options accepted when returning control to the agent after sign-in completes. */
export interface CompleteSignInHandoffOptions {
  /** Why control returned (`'human'`, `'timeout'`, or `'released'`); defaults to `'human'`. */
  readonly returnReason?: 'human' | 'timeout' | 'released' | undefined
  /** Optional cancellation signal for offscreen reparenting. */
  readonly signal?: AbortSignal | undefined
}

/** Outcome of returning control from a browser-tab sign-in handoff. */
export interface CompleteSignInHandoffResult {
  /** Updated inactive sign-in handoff state. */
  readonly state: AgentTabSignInHandoffState
  /** Completed takeover id, when a takeover was active. */
  readonly takeoverId?: string | undefined
  /** Total duration in milliseconds the person controlled the tab. */
  readonly durationMs: number
  /** Return reason logged on `computer/takeover`. */
  readonly returnReason: 'human' | 'timeout' | 'released'
}

const PASSWORD_AUTOCOMPLETE = new Set(['current-password', 'new-password'])
const OTP_HINT_RE = /\b(otp|2fa|mfa|totp|one[- ]?time|verification\s+code|security\s+code|authenticator\s+code|passcode)\b/iu
const WEBAUTHN_HINT_RE = /\b(passkey|webauthn|security\s+key|fido2|biometric\s+sign[- ]?in)\b/iu
const SSO_HOST_PATTERNS = [
  'accounts.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'github.com',
  'okta.com',
  'auth0.com',
  'onelogin.com',
  'duo.com',
] as const
const SSO_PATH_RE = /\/(oauth2?|saml2?|oidc|sso|authorize|login\/oauth|signin|sign-in)\b/iu

/**
 * CDP methods that mutate page input, focus, or DOM values and MUST be locked out during human sign-in handoff.
 */
export const TAB_TAKEOVER_LOCKED_METHODS: ReadonlySet<string> = new Set([
  'Page.navigate',
  'Page.navigateToHistoryEntry',
  'Page.reload',
  'Page.captureScreenshot',
  'Page.startScreencast',
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'DOM.setAttributeValue',
  'DOM.setAttributesAsText',
  'DOM.setNodeValue',
  'DOM.focus',
])

/**
 * Check whether a CDP method is blocked while an agent browser tab is locked for human sign-in takeover.
 * @param method - CDP method name.
 * @returns `true` when the command must be refused during active takeover.
 */
export function isTabTakeoverLockedMethod(method: string): boolean {
  return method.startsWith('Input.') || TAB_TAKEOVER_LOCKED_METHODS.has(method)
}

/**
 * Check whether a CDP command attempts to type or write into the focused element, requiring pre-input auth inspection.
 * @param method - CDP method name.
 * @param params - Optional CDP method parameters (never logged).
 * @returns `true` when pre-input password/auth inspection should run before forwarding.
 */
export function isTabAuthSensitiveInputCommand(method: string, params?: Record<string, unknown>): boolean {
  if (method === 'Input.insertText') return true
  if (method === 'Input.dispatchKeyEvent') {
    const type = typeof params?.type === 'string' ? params.type : ''
    return type === 'keyDown' || type === 'rawKeyDown' || type === 'char'
  }
  if (method === 'DOM.setAttributeValue') {
    return params?.name === 'value'
  }
  return false
}

/**
 * Pure read-only DOM script collecting structural authentication cues without reading `.value` or typed text.
 */
export const DOM_AUTH_INSPECTION_EXPRESSION = `(() => {
  const el = document.activeElement;
  const tag = el && el.tagName ? String(el.tagName).toLowerCase() : '';
  const type = el && typeof el.getAttribute === 'function' ? String(el.getAttribute('type') || '').toLowerCase() : '';
  const autocomplete = el && typeof el.getAttribute === 'function' ? String(el.getAttribute('autocomplete') || '').toLowerCase() : '';
  const inputMode = el && typeof el.getAttribute === 'function' ? String(el.getAttribute('inputmode') || '').toLowerCase() : '';
  const hintParts = el && typeof el.getAttribute === 'function'
    ? [el.getAttribute('name'), el.getAttribute('id'), el.getAttribute('placeholder'), el.getAttribute('aria-label')].filter(Boolean)
    : [];
  const isVisible = (node) => {
    if (!node || typeof node.getBoundingClientRect !== 'function') return false;
    const rect = node.getBoundingClientRect();
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
    return rect.width > 0 && rect.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
  };
  const passwordInputs = Array.from(document.querySelectorAll('input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"]'));
  const hasVisiblePasswordInput = passwordInputs.some(isVisible);
  const otpInputs = Array.from(document.querySelectorAll('input[autocomplete="one-time-code"]'));
  const hasOtpCue = otpInputs.some(isVisible);
  const webauthnNodes = Array.from(document.querySelectorAll('[autocomplete~="webauthn"], [data-webauthn], [data-passkey]'));
  const hasWebAuthnCue = webauthnNodes.some(isVisible);
  const ssoForm = Boolean(document.querySelector('form[action*="oauth"], form[action*="saml"], form[action*="sso"], form[action*="signin"], form[action*="login"]'));
  return {
    origin: typeof location === 'object' && location ? String(location.origin || '') : '',
    pathname: typeof location === 'object' && location ? String(location.pathname || '') : '',
    activeTag: tag,
    activeType: type,
    activeAutocomplete: autocomplete,
    activeInputMode: inputMode,
    activeFieldHint: hintParts.join(' ').slice(0, 120),
    hasVisiblePasswordInput,
    hasOtpCue,
    hasWebAuthnCue,
    hasSsoCue: ssoForm,
  };
})()`

/**
 * Classify structural DOM metadata for password, OTP/2FA, WebAuthn, or SSO authentication surfaces.
 * @param meta - Read-only structural DOM attributes (never contains typed values).
 * @returns Structured detection result.
 */
export function detectAuthSurfaceFromDomMetadata(meta: DomAuthMetadata): AuthSurfaceDetection {
  const siteOrigin = typeof meta.origin === 'string' && meta.origin.length > 0 && meta.origin !== 'null'
    ? meta.origin
    : undefined
  const activeType = (meta.activeType ?? '').trim().toLowerCase()
  const autocompleteTokens = (meta.activeAutocomplete ?? '').trim().toLowerCase().split(/\s+/u).filter(Boolean)
  const hint = (meta.activeFieldHint ?? '').trim()

  if (activeType === 'password') {
    return { detected: true, kind: 'password', ...(siteOrigin === undefined ? {} : { siteOrigin }), cue: 'input[type=password]' }
  }
  const passwordAc = autocompleteTokens.find(token => PASSWORD_AUTOCOMPLETE.has(token))
  if (passwordAc !== undefined) {
    return { detected: true, kind: 'password', ...(siteOrigin === undefined ? {} : { siteOrigin }), cue: `autocomplete=${passwordAc}` }
  }
  if (autocompleteTokens.includes('webauthn') || meta.hasWebAuthnCue === true || WEBAUTHN_HINT_RE.test(hint)) {
    return { detected: true, kind: 'webauthn', ...(siteOrigin === undefined ? {} : { siteOrigin }), cue: 'webauthn' }
  }
  if (autocompleteTokens.includes('one-time-code') || meta.hasOtpCue === true
    || ((meta.activeInputMode === 'numeric' || activeType === 'tel' || activeType === 'number') && OTP_HINT_RE.test(hint))
    || OTP_HINT_RE.test(hint)) {
    return { detected: true, kind: 'otp', ...(siteOrigin === undefined ? {} : { siteOrigin }), cue: 'one-time-code' }
  }
  if (meta.hasVisiblePasswordInput === true) {
    return { detected: true, kind: 'password', ...(siteOrigin === undefined ? {} : { siteOrigin }), cue: 'visible-password-input' }
  }
  const parsedHost = siteOrigin !== undefined && URL.canParse(siteOrigin) ? new URL(siteOrigin).hostname.toLowerCase() : ''
  const isKnownSsoHost = SSO_HOST_PATTERNS.some(host => parsedHost === host || parsedHost.endsWith(`.${host}`))
  const isSsoPath = typeof meta.pathname === 'string' && SSO_PATH_RE.test(meta.pathname)
  if ((isKnownSsoHost && isSsoPath) || (meta.hasSsoCue === true && isSsoPath)) {
    return { detected: true, kind: 'sso', ...(siteOrigin === undefined ? {} : { siteOrigin }), cue: 'sso-signin' }
  }
  return { detected: false, ...(siteOrigin === undefined ? {} : { siteOrigin }) }
}

/**
 * Inspect CDP Accessibility tree nodes (`Accessibility.getFullAXTree`) for protected password, OTP, or passkey cues.
 * @param nodes - Accessibility nodes from CDP.
 * @param siteOrigin - Optional active page origin.
 * @returns Structured detection result.
 */
export function detectAuthSurfaceFromAxNodes(
  nodes: readonly AxNodeLike[],
  siteOrigin?: string,
): AuthSurfaceDetection {
  for (const node of nodes) {
    const role = typeof node.role?.value === 'string' ? node.role.value.toLowerCase() : ''
    const label = [
      typeof node.name?.value === 'string' ? node.name.value : '',
      typeof node.description?.value === 'string' ? node.description.value : '',
    ].join(' ').trim()
    const props = node.properties ?? []
    const isProtected = props.some(prop => prop.name === 'protected' && prop.value?.value === true)
    const autocompleteProp = props.find(prop => prop.name === 'autocomplete')?.value?.value
    const autocomplete = typeof autocompleteProp === 'string' ? autocompleteProp.toLowerCase() : ''

    if (isProtected || role === 'password' || PASSWORD_AUTOCOMPLETE.has(autocomplete)) {
      return {
        detected: true,
        kind: 'password',
        ...(siteOrigin === undefined ? {} : { siteOrigin }),
        cue: isProtected ? 'ax:protected' : 'ax:password',
      }
    }
    if (autocomplete === 'one-time-code' || ((role === 'textbox' || role === 'textfield') && OTP_HINT_RE.test(label))) {
      return {
        detected: true,
        kind: 'otp',
        ...(siteOrigin === undefined ? {} : { siteOrigin }),
        cue: 'ax:otp',
      }
    }
    if (autocomplete.includes('webauthn') || WEBAUTHN_HINT_RE.test(label)) {
      return {
        detected: true,
        kind: 'webauthn',
        ...(siteOrigin === undefined ? {} : { siteOrigin }),
        cue: 'ax:webauthn',
      }
    }
  }
  return { detected: false, ...(siteOrigin === undefined ? {} : { siteOrigin }) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Inspect an open Electron agent browser tab over its CDP bridge using DOM metadata + Accessibility tree.
 * Never reads or logs input `.value` or typed credentials.
 * @param bridge - Electron tab bridge executing read-only CDP queries.
 * @param tabId - Logical tab identifier.
 * @param signal - Cancels inspection commands.
 * @param fallbackOrigin - Optional known page origin if DOM inspection is unavailable.
 * @returns Combined DOM and AX authentication detection result.
 */
export async function inspectTabAuthSurface(
  bridge: ElectronTabBridge,
  tabId: string,
  signal: AbortSignal,
  fallbackOrigin?: string,
): Promise<AuthSurfaceDetection> {
  signal.throwIfAborted()
  let detectedOrigin = fallbackOrigin
  try {
    const evalReply = await bridge.sendCdpCommand(
      tabId,
      'Runtime.evaluate',
      { expression: DOM_AUTH_INSPECTION_EXPRESSION, returnByValue: true },
      undefined,
      signal,
    )
    signal.throwIfAborted()
    const resultObj = isRecord(evalReply.result) ? evalReply.result : undefined
    const meta = isRecord(resultObj?.value) ? resultObj.value as DomAuthMetadata : undefined
    if (meta !== undefined) {
      const domHit = detectAuthSurfaceFromDomMetadata(meta)
      if (domHit.siteOrigin !== undefined) detectedOrigin = domHit.siteOrigin
      if (domHit.detected) return domHit
    }
  } catch (_domUnavailable) {
    signal.throwIfAborted()
    // Fall through to Accessibility inspection when DOM evaluation is unavailable.
  }

  try {
    const axReply = await bridge.sendCdpCommand(
      tabId,
      'Accessibility.getFullAXTree',
      {},
      undefined,
      signal,
    )
    signal.throwIfAborted()
    if (Array.isArray(axReply.nodes)) {
      const axHit = detectAuthSurfaceFromAxNodes(axReply.nodes as readonly AxNodeLike[], detectedOrigin)
      if (axHit.detected) return axHit
    }
  } catch (_axUnavailable) {
    signal.throwIfAborted()
    // Accessibility domain may be disabled on blank/uninitialized tabs.
  }

  return { detected: false, ...(detectedOrigin === undefined ? {} : { siteOrigin: detectedOrigin }) }
}
