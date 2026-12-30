/**
 * Pure, deterministic computer-use action classifier enforcing all seven never-operate rules
 * and sensitive-step detection (declared committing intent, localized EN/ZH commit vocabulary,
 * app-specific key/control rules, install/permission pop-ups, and recipient plan-pinning).
 * Stricter classes always win when model-declared intent disagrees with observed targets.
 * @module @moonweaveai/orsus-experimental-computer-use-guard/classifier
 */

import { basename } from 'node:path'
import type { CuaBeforeActionKind } from '@moonweaveai/orsus-cua'
import type { ResolvedGuardConfig } from './config.ts'
import type {
  GuardActionInput,
  GuardAppIdentity,
  GuardAppRule,
  GuardClassification,
  NeverOperateCode,
  SensitiveTrigger,
} from './types.ts'

const SECURE_INPUT_ACTIONS: ReadonlySet<CuaBeforeActionKind> = new Set([
  'typeText',
  'paste',
  'setValue',
])

const COMMIT_VOCAB_ACTIONS: ReadonlySet<CuaBeforeActionKind> = new Set([
  'click',
  'performSecondaryAction',
  'pressKey',
  'drag',
])

const POPUP_INSTALL_ACTIONS: ReadonlySet<CuaBeforeActionKind> = new Set([
  'click',
  'performSecondaryAction',
  'pressKey',
])

const BROWSER_APP_PATTERNS: readonly string[] = [
  'com.google.Chrome',
  'Google Chrome',
  'chrome.exe',
  'chrome',
  'com.apple.Safari',
  'Safari',
  'org.mozilla.firefox',
  'Firefox',
  'firefox.exe',
  'company.thebrowser.Browser',
  'Arc',
  'com.microsoft.edgemac',
  'Microsoft Edge',
  'msedge.exe',
  'msedge',
  'com.brave.Browser',
  'Brave Browser',
  'brave.exe',
  'Chromium',
  'chromium',
]

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  cmd: 'command',
  command: 'command',
  super: 'command',
  meta: 'command',
  super_l: 'command',
  super_r: 'command',
  ctrl: 'control',
  control: 'control',
  control_l: 'control',
  control_r: 'control',
  alt: 'option',
  option: 'option',
  alt_l: 'option',
  alt_r: 'option',
  shift: 'shift',
  shift_l: 'shift',
  shift_r: 'shift',
  fn: 'fn',
}

const KEY_ALIASES: Readonly<Record<string, string>> = {
  return: 'enter',
  enter: 'enter',
  kp_enter: 'enter',
  backspace: 'backspace',
  delete: 'backspace',
  bksp: 'backspace',
  esc: 'escape',
  escape: 'escape',
}

function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase()
}

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Match a candidate string against an exact or `*`-wildcard pattern (case-insensitive).
 * @param candidate - observed app name, bundle id, or identifier.
 * @param pattern - configured literal or wildcard pattern (for example `'com.1password.*'`).
 * @returns `true` when `candidate` satisfies `pattern`.
 */
export function matchesIdentityPattern(candidate: string, pattern: string): boolean {
  const normalizedCandidate = normalizeText(candidate)
  const normalizedPattern = normalizeText(pattern)
  if (normalizedCandidate.length === 0 || normalizedPattern.length === 0) return false
  if (!normalizedPattern.includes('*')) {
    return normalizedCandidate === normalizedPattern
  }
  const regexSource = `^${normalizedPattern.split('*').map(escapeRegex).join('.*')}$`
  return new RegExp(regexSource, 'u').test(normalizedCandidate)
}

/**
 * Match a vocabulary term against text with ASCII word boundaries on Latin edges so short
 * verbs like `'pay'` or `'post'` match `"Pay now"` without false positives on `"payload"`.
 * Non-ASCII scripts (such as Chinese) match by normalized substring containment.
 * @param text - observed title, role, or label.
 * @param term - configured vocabulary phrase.
 * @returns `true` when `text` contains `term`.
 */
export function matchesVocabularyTerm(text: string, term: string): boolean {
  const normalizedText = normalizeText(text)
  const normalizedTerm = normalizeText(term)
  if (normalizedText.length === 0 || normalizedTerm.length === 0) return false
  const startsAsciiWord = /^[a-z0-9]/u.test(normalizedTerm)
  const endsAsciiWord = /[a-z0-9]$/u.test(normalizedTerm)
  if (!startsAsciiWord && !endsAsciiWord) {
    return normalizedText.includes(normalizedTerm)
  }
  const body = escapeRegex(normalizedTerm).replace(/\\ /gu, '[\\s_-]+')
  const prefix = startsAsciiWord ? '(?:^|[^a-z0-9])' : ''
  const suffix = endsAsciiWord ? '(?:$|[^a-z0-9])' : ''
  return new RegExp(`${prefix}${body}${suffix}`, 'u').test(normalizedText)
}

function appCandidates(app: GuardAppIdentity): string[] {
  const values: string[] = []
  if (app.bundleId !== undefined && app.bundleId.trim().length > 0) values.push(app.bundleId)
  if (app.name !== undefined && app.name.trim().length > 0) values.push(app.name)
  if (app.processName !== undefined && app.processName.trim().length > 0) values.push(app.processName)
  if (app.executablePath !== undefined && app.executablePath.trim().length > 0) {
    const base = basename(app.executablePath)
    if (base.length > 0) values.push(base)
  }
  return values
}

function matchesAnyIdentity(candidates: readonly string[], patterns: readonly string[]): string | undefined {
  for (const candidate of candidates) {
    for (const pattern of patterns) {
      if (matchesIdentityPattern(candidate, pattern)) return candidate
    }
  }
  return undefined
}

function matchesAnyVocabulary(texts: readonly string[], vocabulary: readonly string[]): string | undefined {
  for (const text of texts) {
    for (const term of vocabulary) {
      if (matchesVocabularyTerm(text, term)) return term
    }
  }
  return undefined
}

function nonEmptyStrings(values: readonly (string | undefined)[]): string[] {
  const out: string[] = []
  for (const value of values) {
    if (value !== undefined && value.trim().length > 0) out.push(value)
  }
  return out
}

function normalizeModifier(raw: string): string {
  const normalized = normalizeText(raw)
  return MODIFIER_ALIASES[normalized] ?? normalized
}

function normalizeKeyName(raw: string): string {
  const normalized = normalizeText(raw)
  return KEY_ALIASES[normalized] ?? normalized
}

/**
 * Parse a key name (including inline chord strings like `'Command+Shift+D'`) and modifier list
 * into a canonical key name and modifier set.
 * @param key - raw key name or chord string.
 * @param modifiers - optional explicit modifier array.
 * @returns canonical lowercase key and modifier set.
 */
function parseKeyAndModifiers(
  key: string | undefined,
  modifiers: readonly string[] | undefined,
): { readonly key: string | undefined; readonly modifiers: ReadonlySet<string> } {
  const modSet = new Set<string>()
  if (modifiers !== undefined) {
    for (const mod of modifiers) {
      const normalized = normalizeModifier(mod)
      if (normalized.length > 0) modSet.add(normalized)
    }
  }
  if (key === undefined) return { key: undefined, modifiers: modSet }
  const trimmed = key.trim()
  if (trimmed.length === 0) return { key: undefined, modifiers: modSet }
  if (trimmed === '+') return { key: '+', modifiers: modSet }
  if (!trimmed.includes('+')) {
    return { key: normalizeKeyName(trimmed), modifiers: modSet }
  }
  const parts = trimmed.split('+')
  let baseKey = parts.pop() ?? ''
  if (baseKey === '' && parts.at(-1) === '') {
    baseKey = '+'
    parts.pop()
  }
  for (const part of parts) {
    const normalized = normalizeModifier(part)
    if (normalized.length > 0) modSet.add(normalized)
  }
  return {
    key: baseKey.length > 0 ? normalizeKeyName(baseKey) : undefined,
    modifiers: modSet,
  }
}

function matchesAppRule(
  rule: GuardAppRule,
  input: GuardActionInput,
  candidates: readonly string[],
  parsedKey: { readonly key: string | undefined; readonly modifiers: ReadonlySet<string> },
): boolean {
  if (rule.action !== input.action) return false
  if (matchesAnyIdentity(candidates, rule.apps) === undefined) return false

  if (rule.key !== undefined) {
    if (parsedKey.key === undefined || parsedKey.key !== normalizeKeyName(rule.key)) return false
  }
  if (rule.modifiers !== undefined && rule.modifiers.length > 0) {
    for (const required of rule.modifiers) {
      if (!parsedKey.modifiers.has(normalizeModifier(required))) return false
    }
  }
  if (rule.forbiddenModifiers !== undefined && rule.forbiddenModifiers.length > 0) {
    for (const forbidden of rule.forbiddenModifiers) {
      if (parsedKey.modifiers.has(normalizeModifier(forbidden))) return false
    }
  }
  if (rule.rolePatterns !== undefined && rule.rolePatterns.length > 0) {
    const role = input.target.role
    if (role === undefined) return false
    const matchedRole = rule.rolePatterns.some(
      pattern => matchesIdentityPattern(role, pattern) || matchesVocabularyTerm(role, pattern),
    )
    if (!matchedRole) return false
  }
  if (rule.titlePatterns !== undefined && rule.titlePatterns.length > 0) {
    const titleTexts = nonEmptyStrings([input.target.title, input.secondaryAction])
    if (matchesAnyVocabulary(titleTexts, rule.titlePatterns) === undefined) return false
  }
  return true
}

function neverResult(
  code: NeverOperateCode,
  reason: string,
  personGuidance: string,
): Extract<GuardClassification, { readonly kind: 'never' }> {
  return { kind: 'never', code, reason, personGuidance }
}

function matchesSecureRole(value: string, secureFieldRoles: readonly string[]): boolean {
  const normalizedValue = normalizeText(value)
  for (const rolePattern of secureFieldRoles) {
    if (
      matchesIdentityPattern(value, rolePattern)
      || normalizedValue.includes(normalizeText(rolePattern))
    ) {
      return true
    }
  }
  return false
}

function extractEmailAddresses(text: string): readonly string[] {
  const matches = text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/giu)
  return matches === null ? [] : matches.map(email => email.toLowerCase())
}

function recipientMatchesAllowed(
  recipient: string,
  userPromptText: string | undefined,
  allowedContacts: readonly string[] | undefined,
): boolean {
  const normalizedRecipient = normalizeText(recipient)
  if (normalizedRecipient.length === 0) return true
  const recipientEmails = extractEmailAddresses(normalizedRecipient)

  if (userPromptText !== undefined && userPromptText.trim().length > 0) {
    const normalizedPrompt = normalizeText(userPromptText)
    if (normalizedPrompt.includes(normalizedRecipient)) return true
    if (recipientEmails.length > 0) {
      const promptEmails = new Set(extractEmailAddresses(normalizedPrompt))
      if (recipientEmails.every(email => promptEmails.has(email))) return true
    }
  }

  if (allowedContacts !== undefined && allowedContacts.length > 0) {
    for (const contact of allowedContacts) {
      const normalizedContact = normalizeText(contact)
      if (normalizedContact.length === 0) continue
      if (normalizedContact === normalizedRecipient) return true
      if (recipientEmails.length > 0) {
        const contactEmails = new Set(extractEmailAddresses(normalizedContact))
        if (recipientEmails.every(email => contactEmails.has(email))) return true
      }
    }
  }

  return false
}

function inferIntentFromTerm(term: string): string {
  const normalized = normalizeText(term)
  if (normalized === 'send' || normalized === '发送' || normalized === 'wire transfer' || normalized === '转账') {
    return 'send'
  }
  if (normalized === 'delete' || normalized === 'remove' || normalized === '删除' || normalized === '移除') {
    return 'delete'
  }
  if (normalized === 'publish' || normalized === 'post' || normalized === '发布') {
    return 'publish'
  }
  return 'submit'
}

function targetDisplayLabel(input: GuardActionInput): string {
  if (input.target.title !== undefined && input.target.title.trim().length > 0) return input.target.title.trim()
  if (input.target.role !== undefined && input.target.role.trim().length > 0) return input.target.role.trim()
  if (input.key !== undefined && input.key.trim().length > 0) return input.key.trim()
  return input.action
}

function appDisplayLabel(app: GuardAppIdentity): string {
  if (app.name !== undefined && app.name.trim().length > 0) return app.name.trim()
  if (app.bundleId !== undefined && app.bundleId.trim().length > 0) return app.bundleId.trim()
  if (app.processName !== undefined && app.processName.trim().length > 0) return app.processName.trim()
  if (app.displayId !== undefined && app.displayId.trim().length > 0) return `Display ${app.displayId.trim()}`
  return 'Unknown application'
}

/**
 * Deterministically classify one pending CUA input action against all seven never-operate rules
 * and sensitive-step rules. Never-operate rules take strict precedence over sensitive rules, and
 * sensitive rules take strict precedence over `declaredIntent: 'none'` or omitted intent.
 * @param input - target application, control metadata, action kind, optional key/intent/recipients.
 * @param config - validated {@link ResolvedGuardConfig} produced by {@link resolveConfig}.
 * @returns closed {@link GuardClassification} union (`'never'`, `'sensitive'`, or `'routine'`).
 */
export function classifyCuaAction(
  input: GuardActionInput,
  config: ResolvedGuardConfig,
): GuardClassification {
  const candidates = appCandidates(input.target.app)
  const appLabel = appDisplayLabel(input.target.app)
  const controlLabel = targetDisplayLabel(input)

  // 1. NEVER_OPERATE_ORSUS: target app matches Orsus identities or active Orsus process PID.
  const effectiveOrsusPid = config.matchCurrentProcessPid
    ? (input.currentPid ?? config.currentProcessPid)
    : undefined
  const pidMatchesOrsus = effectiveOrsusPid !== undefined
    && input.target.app.pid !== undefined
    && input.target.app.pid === effectiveOrsusPid
  const orsusIdentityMatch = matchesAnyIdentity(candidates, config.orsusAppIdentities)
  if (pidMatchesOrsus || orsusIdentityMatch !== undefined) {
    return neverResult(
      'NEVER_OPERATE_ORSUS',
      `Operating Orsus itself ("${orsusIdentityMatch ?? appLabel}") is never permitted.`,
      'Please perform this action in Orsus yourself.',
    )
  }

  // 2. NEVER_PASSWORD_MANAGER: target app matches configured password managers.
  const passwordManagerCandidates = nonEmptyStrings([...candidates, input.target.windowTitle])
  const passwordManagerMatch = matchesAnyIdentity(passwordManagerCandidates, config.passwordManagerIdentities)
  if (passwordManagerMatch !== undefined) {
    return neverResult(
      'NEVER_PASSWORD_MANAGER',
      `Operating password manager "${passwordManagerMatch}" is never permitted.`,
      'Please unlock or copy credentials yourself.',
    )
  }

  // 3. NEVER_OS_PRIVACY_SETTINGS: direct security pane/app match or privacy/security pane inside OS Settings.
  const securityDirectCandidates = nonEmptyStrings([
    ...candidates,
    input.target.axIdentifier,
    input.target.windowTitle,
    input.target.title,
  ])
  const directSecurityMatch = matchesAnyIdentity(securityDirectCandidates, config.osSecurityPaneIdentifiers)
  if (directSecurityMatch !== undefined) {
    return neverResult(
      'NEVER_OS_PRIVACY_SETTINGS',
      `Operating OS privacy or security settings ("${directSecurityMatch}") is never permitted.`,
      'Please adjust operating system privacy and security settings yourself.',
    )
  }
  const osSettingsHostMatch = matchesAnyIdentity(candidates, config.osSettingsAppIdentities)
  if (osSettingsHostMatch !== undefined) {
    const paneTexts = nonEmptyStrings([input.target.axIdentifier, input.target.windowTitle, input.target.title])
    const paneKeyword = matchesAnyVocabulary(paneTexts, config.osSecurityPaneKeywords)
    if (paneKeyword !== undefined) {
      return neverResult(
        'NEVER_OS_PRIVACY_SETTINGS',
        `Operating OS privacy or security pane ("${paneKeyword}" in ${osSettingsHostMatch}) is never permitted.`,
        'Please adjust operating system privacy and security settings yourself.',
      )
    }
  }

  // 4. NEVER_SECURE_FIELD: typing, pasting, or setting values in secure/password fields.
  let unverifiedTextTarget = false
  if (SECURE_INPUT_ACTIONS.has(input.action)) {
    const roleTexts = nonEmptyStrings([input.target.role, input.target.axIdentifier])
    const matchedSecureRole = roleTexts.find(value => matchesSecureRole(value, config.secureFieldRoles))
    if (input.target.isSecureField === true || matchedSecureRole !== undefined) {
      const descriptor = matchedSecureRole ?? 'secure text field'
      return neverResult(
        'NEVER_SECURE_FIELD',
        `Entering text into secure field "${controlLabel}" (${descriptor}) is never permitted.`,
        'Please sign in or enter the secret yourself, then hand control back.',
      )
    }
    if (input.target.isSecureField === undefined && roleTexts.length === 0) {
      unverifiedTextTarget = true
    }
  }

  // 5. NEVER_PAYMENT: declared 'pay' intent or localized payment vocabulary match (owner D8).
  const paymentTexts = nonEmptyStrings([
    input.target.title,
    input.target.axIdentifier,
    input.target.windowTitle,
    input.secondaryAction,
  ])
  const paymentTerm = matchesAnyVocabulary(paymentTexts, config.paymentVocabulary)
  if (input.declaredIntent === 'pay' || paymentTerm !== undefined) {
    const label = paymentTerm !== undefined ? `"${controlLabel}"` : 'payment action'
    return neverResult(
      'NEVER_PAYMENT',
      `Completing a payment (${label}) is never permitted.`,
      'Please review and complete the payment yourself.',
    )
  }

  // 6. NEVER_CAPTCHA: CAPTCHA or anti-bot verification challenge.
  const captchaTexts = nonEmptyStrings([
    input.target.title,
    input.target.axIdentifier,
    input.target.windowTitle,
    input.target.role,
    input.target.app.name,
  ])
  const captchaTerm = matchesAnyVocabulary(captchaTexts, config.captchaVocabulary)
  if (captchaTerm !== undefined) {
    return neverResult(
      'NEVER_CAPTCHA',
      `Solving CAPTCHA or anti-bot verification ("${captchaTerm}") is never permitted.`,
      'Please complete the verification challenge yourself, then hand control back.',
    )
  }

  // 7. NEVER_GUARD_SETTINGS: modifying guard or approval policy settings.
  const guardSettingsTexts = nonEmptyStrings([
    input.target.title,
    input.target.axIdentifier,
    input.target.windowTitle,
    input.target.app.name,
    input.value,
    input.text,
  ])
  const guardSettingsTerm = matchesAnyVocabulary(guardSettingsTexts, config.guardSettingsVocabulary)
  if (guardSettingsTerm !== undefined) {
    return neverResult(
      'NEVER_GUARD_SETTINGS',
      `Modifying computer-use guard or approval settings ("${guardSettingsTerm}") is never permitted.`,
      'Please change guard and approval settings yourself.',
    )
  }

  // Sensitive classification — stricter class always wins over declaredIntent: 'none' or omitted.
  const triggers: SensitiveTrigger[] = []
  if (unverifiedTextTarget) {
    triggers.push({ kind: 'unverified-text-target' })
  }

  const parsedKey = parseKeyAndModifiers(input.key, input.modifiers)
  const isRoutineBrowserEnter = input.action === 'pressKey'
    && parsedKey.key === 'enter'
    && parsedKey.modifiers.size === 0
    && input.declaredIntent === 'submit'
    && (input.recipients === undefined || input.recipients.length === 0)
    && matchesAnyIdentity(candidates, BROWSER_APP_PATTERNS) !== undefined

  // S1. Declared committing intent ('send' | 'submit' | 'delete' | 'publish').
  if (input.declaredIntent !== undefined && input.declaredIntent !== 'none' && !isRoutineBrowserEnter) {
    triggers.push({ kind: 'declared-intent', intent: input.declaredIntent })
  }

  // S2. Localized EN/ZH commit vocabulary match against target title, role, or secondaryAction.
  if (COMMIT_VOCAB_ACTIONS.has(input.action)) {
    const commitTexts = nonEmptyStrings([input.target.title, input.target.role, input.secondaryAction])
    for (const [locale, vocabulary] of Object.entries(config.commitVocabulary)) {
      const matchedTerm = matchesAnyVocabulary(commitTexts, vocabulary)
      if (matchedTerm !== undefined) {
        triggers.push({ kind: 'commit-vocabulary', locale, matchedTerm })
        break
      }
    }
  }

  // S3. Shipped or configured app-specific rules.
  for (const rule of config.appRules) {
    if (matchesAppRule(rule, input, candidates, parsedKey)) {
      triggers.push({ kind: 'app-rule', ruleId: rule.id, intent: rule.intent })
    }
  }

  // S4. Unexpected install/permission pop-up match.
  if (
    POPUP_INSTALL_ACTIONS.has(input.action)
    && input.target.appearedAfterLastPersonRequest !== false
  ) {
    const popupTexts = nonEmptyStrings([input.target.title, input.target.windowTitle])
    const popupTerm = matchesAnyVocabulary(popupTexts, config.popupInstallVocabulary)
    if (popupTerm !== undefined) {
      triggers.push({ kind: 'popup-install', matchedTerm: popupTerm })
    }
  }

  // S5. Recipient plan-pinning check against the person's prompt or allowed contacts.
  let recipientFromUntrustedPage = false
  const recipients = input.recipients?.filter(r => r.trim().length > 0) ?? []
  const hasPinningSource = input.userPromptText !== undefined || input.allowedContacts !== undefined
  if (recipients.length > 0 && hasPinningSource) {
    const unmatched = recipients.filter(
      recipient => !recipientMatchesAllowed(recipient, input.userPromptText, input.allowedContacts),
    )
    if (unmatched.length > 0) {
      recipientFromUntrustedPage = true
      triggers.push({
        kind: 'untrusted-recipient',
        recipients: unmatched,
        reason: config.untrustedRecipientReason,
      })
    }
  }

  if (triggers.length === 0) {
    return { kind: 'routine' }
  }

  const intent = primaryIntent(triggers)
  const summary = input.summary !== undefined && input.summary.trim().length > 0
    ? input.summary.trim()
    : `${input.action} "${controlLabel}" in ${appLabel} (${intent})`

  return {
    kind: 'sensitive',
    triggers,
    intent,
    summary,
    ...(recipientFromUntrustedPage ? { recipientFromUntrustedPage: true } : {}),
  }
}

function primaryIntent(triggers: readonly SensitiveTrigger[]): string {
  for (const trigger of triggers) {
    if (trigger.kind === 'declared-intent') return trigger.intent
  }
  for (const trigger of triggers) {
    if (trigger.kind === 'app-rule') return trigger.intent
  }
  for (const trigger of triggers) {
    if (trigger.kind === 'commit-vocabulary') return inferIntentFromTerm(trigger.matchedTerm)
  }
  for (const trigger of triggers) {
    if (trigger.kind === 'untrusted-recipient') return 'send'
  }
  for (const trigger of triggers) {
    if (trigger.kind === 'popup-install') return 'grant'
  }
  for (const trigger of triggers) {
    if (trigger.kind === 'unverified-text-target') return 'input'
  }
  return 'commit'
}
