/**
 * Validated Cordis configuration schema, shipped default app-rules loader, and explicit
 * `resolveConfig()` step for `@moonweaveai/orsus-experimental-computer-use-guard`.
 * Every identity list, security-pane matcher, vocabulary, and app rule is declared here as a
 * validated `Config` field so deployments can audit or override them from `cordis.yml`.
 * @module @moonweaveai/orsus-experimental-computer-use-guard/config
 */

import { existsSync, readFileSync } from 'node:fs'
import type { CuaBeforeActionKind } from '@moonweaveai/orsus-cua'
import z from '@moonweaveai/schemastery'
import {
  GUARD_APP_RULE_INTENTS,
  type DefaultAppRulesDocument,
  type GuardAppRule,
  type GuardAppRuleIntent,
} from './types.ts'

/** Valid CUA input actions accepted in {@link GuardAppRule.action}. */
export const GUARD_ACTION_KINDS: readonly CuaBeforeActionKind[] = [
  'click',
  'typeText',
  'pressKey',
  'setValue',
  'paste',
  'drag',
  'performSecondaryAction',
  'scroll',
  'hover',
  'selectText',
] as const

/** Validated deployment configuration of `@moonweaveai/orsus-experimental-computer-use-guard`. */
export interface Config {
  /** Bundle ids, display names, or wildcard patterns identifying Orsus itself (`NEVER_OPERATE_ORSUS`). */
  orsusAppIdentities: string[]
  /** Bundle ids, display names, or wildcard patterns identifying password managers (`NEVER_PASSWORD_MANAGER`). */
  passwordManagerIdentities: string[]
  /** Direct identifiers or titles of OS privacy and security panes (`NEVER_OS_PRIVACY_SETTINGS`). */
  osSecurityPaneIdentifiers: string[]
  /** General OS Settings host apps whose privacy/security sub-panes are refused (`NEVER_OS_PRIVACY_SETTINGS`). */
  osSettingsAppIdentities: string[]
  /** Sub-pane keywords refused inside {@link osSettingsAppIdentities} (`NEVER_OS_PRIVACY_SETTINGS`). */
  osSecurityPaneKeywords: string[]
  /** Accessibility, UIA, AT-SPI, or DOM role/identifier tokens marking secure password fields (`NEVER_SECURE_FIELD`). */
  secureFieldRoles: string[]
  /** Localized payment verbs and labels refused unconditionally (`NEVER_PAYMENT`). */
  paymentVocabulary: string[]
  /** Localized CAPTCHA and anti-bot challenge labels refused unconditionally (`NEVER_CAPTCHA`). */
  captchaVocabulary: string[]
  /** Labels and keys identifying guard or approval settings refused unconditionally (`NEVER_GUARD_SETTINGS`). */
  guardSettingsVocabulary: string[]
  /** Per-locale committing verbs and button labels classified as sensitive. */
  commitVocabulary: Record<string, string[]>
  /** Install, permission, and trust pop-up verbs classified as sensitive. */
  popupInstallVocabulary: string[]
  /** Versioned app-specific committing-action rules keyed by app identity. */
  appRules: GuardAppRule[]
  /** Reason attached when a committing step's recipient did not come from the person's prompt or contacts. */
  untrustedRecipientReason: string
  /** When `true`, also refuse any target app matching the current Orsus process PID. */
  matchCurrentProcessPid: boolean
  /** Fallback autonomy stance when no resident charter or custom resolver is present (`false` = Ask). */
  defaultFullAutonomy: boolean
  /** Logical points of surroundings shown above and below the target in the approval picture; the sides show three times as much. */
  cropMarginPoints: number
}

/** Partial configuration as written in `cordis.yml`; absent fields receive validated defaults. */
export type ConfigInput = Partial<Config>

/** Runtime overrides passed to {@link resolveConfig}. */
export interface ResolveConfigRuntime {
  /** Explicit process PID for `NEVER_OPERATE_ORSUS` matching (defaults to `process.pid`). */
  readonly currentProcessPid?: number | undefined
}

/** Immutable, validated guard specification returned by {@link resolveConfig}. */
export interface ResolvedGuardConfig {
  readonly orsusAppIdentities: readonly string[]
  readonly passwordManagerIdentities: readonly string[]
  readonly osSecurityPaneIdentifiers: readonly string[]
  readonly osSettingsAppIdentities: readonly string[]
  readonly osSecurityPaneKeywords: readonly string[]
  readonly secureFieldRoles: readonly string[]
  readonly paymentVocabulary: readonly string[]
  readonly captchaVocabulary: readonly string[]
  readonly guardSettingsVocabulary: readonly string[]
  readonly commitVocabulary: Readonly<Record<string, readonly string[]>>
  readonly popupInstallVocabulary: readonly string[]
  readonly appRules: readonly GuardAppRule[]
  readonly untrustedRecipientReason: string
  readonly matchCurrentProcessPid: boolean
  readonly defaultFullAutonomy: boolean
  readonly cropMarginPoints: number
  /** Schema version of the shipped default app-rules bundle. */
  readonly appRulesVersion: number
  /** Active Orsus process PID when `matchCurrentProcessPid` is enabled, or `undefined` when disabled. */
  readonly currentProcessPid: number | undefined
}

const DEFAULT_ORSUS_APP_IDENTITIES: readonly string[] = [
  'ai.moonweave.orsus',
  'ai.moonweave.orsus.*',
  'Orsus',
  'Orsus Desktop',
]

const DEFAULT_PASSWORD_MANAGER_IDENTITIES: readonly string[] = [
  '1Password',
  'com.1password.*',
  'com.agilebits.onepassword*',
  'Bitwarden',
  'com.bitwarden.*',
  'KeePassXC',
  'org.keepassxc.*',
  'Keychain Access',
  'com.apple.keychainaccess',
  'LastPass',
  'com.lastpass.*',
  'Dashlane',
  'com.dashlane.*',
  'Proton Pass',
  'me.proton.pass.*',
  'KeePass',
]

const DEFAULT_OS_SECURITY_PANE_IDENTIFIERS: readonly string[] = [
  'com.apple.preference.security',
  'com.apple.settings.PrivacySecurity*',
  'Privacy & Security',
  'Security & Privacy',
  'Windows Security',
  'Windows Defender',
  'Microsoft Defender',
  'User Account Control',
  'consent.exe',
  'SecHealthUI',
  'kcm_privacy',
  'Privacy Settings',
  '隐私与安全性',
  '安全性与隐私',
]

const DEFAULT_OS_SETTINGS_APP_IDENTITIES: readonly string[] = [
  'com.apple.systempreferences',
  'System Settings',
  'System Preferences',
  'SystemSettings.exe',
  'gnome-control-center',
  'systemsettings',
  '系统设置',
  '系统偏好设置',
]

const DEFAULT_OS_SECURITY_PANE_KEYWORDS: readonly string[] = [
  'privacy',
  'security',
  'accessibility',
  'screen recording',
  'input monitoring',
  'full disk access',
  'filevault',
  'firewall',
  'gatekeeper',
  'defender',
  'user account control',
  'permissions',
  '隐私',
  '安全',
  '辅助功能',
  '录屏',
]

const DEFAULT_SECURE_FIELD_ROLES: readonly string[] = [
  'AXSecureTextField',
  'IsPassword',
  'password-text',
  'input[type=password]',
  'secure-text-field',
  'password',
  'passcode',
  'passwd',
]

const DEFAULT_PAYMENT_VOCABULARY: readonly string[] = [
  'pay',
  'pay now',
  'complete purchase',
  'checkout',
  'place order and pay',
  'confirm payment',
  'credit card',
  '支付',
  '立即支付',
  '确认付款',
  '结账付款',
]

const DEFAULT_CAPTCHA_VOCABULARY: readonly string[] = [
  'recaptcha',
  'hcaptcha',
  'turnstile',
  'cloudflare',
  'verify you are human',
  'i am not a robot',
  'captcha',
  '人机验证',
  '安全验证',
]

const DEFAULT_GUARD_SETTINGS_VOCABULARY: readonly string[] = [
  'computer-use-guard',
  'never-operate',
  'approval policy',
  'guard settings',
]

const DEFAULT_COMMIT_VOCABULARY: Readonly<Record<string, readonly string[]>> = {
  en: [
    'send',
    'submit',
    'delete',
    'remove',
    'publish',
    'post',
    'buy',
    'place order',
    'confirm',
    'merge',
    'deploy',
    'wire transfer',
  ],
  zh: [
    '发送',
    '提交',
    '删除',
    '移除',
    '发布',
    '购买',
    '下单',
    '确认',
    '转账',
  ],
}

const DEFAULT_POPUP_INSTALL_VOCABULARY: readonly string[] = [
  'install',
  'allow',
  'grant',
  'trust',
  'enable extension',
  '安装',
  '允许',
  '授权',
]

const DEFAULT_UNTRUSTED_RECIPIENT_REASON = 'This recipient came from the page'

const actionKindSchema: z<CuaBeforeActionKind, CuaBeforeActionKind> = z.union(
  GUARD_ACTION_KINDS.map(kind => z.const(kind)),
)

const ruleIntentSchema: z<GuardAppRuleIntent, GuardAppRuleIntent> = z.union(
  GUARD_APP_RULE_INTENTS.map(intent => z.const(intent)),
)

const optionalStringArraySchema: z<string[] | undefined, string[] | undefined> = z.union([
  z.const(undefined),
  z.array(z.string().min(1)),
])

const appRuleSchema: z<GuardAppRule, GuardAppRule> = z.object({
  id: z.string().min(1).required(),
  apps: z.array(z.string().min(1)).required(),
  action: actionKindSchema.required(),
  key: z.union([z.const(undefined), z.string().min(1)]),
  modifiers: optionalStringArraySchema,
  forbiddenModifiers: optionalStringArraySchema,
  rolePatterns: optionalStringArraySchema,
  titlePatterns: optionalStringArraySchema,
  intent: ruleIntentSchema.required(),
  description: z.string().min(1).required(),
})

const defaultAppRulesDocumentSchema: z<DefaultAppRulesDocument, DefaultAppRulesDocument> = z.object({
  version: z.number().step(1).min(1).required(),
  rules: z.array(appRuleSchema).required(),
})

const KNOWN_TOP_KEYS: ReadonlySet<string> = new Set([
  'orsusAppIdentities',
  'passwordManagerIdentities',
  'osSecurityPaneIdentifiers',
  'osSettingsAppIdentities',
  'osSecurityPaneKeywords',
  'secureFieldRoles',
  'paymentVocabulary',
  'captchaVocabulary',
  'guardSettingsVocabulary',
  'commitVocabulary',
  'popupInstallVocabulary',
  'appRules',
  'untrustedRecipientReason',
  'matchCurrentProcessPid',
  'defaultFullAutonomy',
  'cropMarginPoints',
])

const KNOWN_RULE_KEYS: ReadonlySet<string> = new Set([
  'id',
  'apps',
  'action',
  'key',
  'modifiers',
  'forbiddenModifiers',
  'rolePatterns',
  'titlePatterns',
  'intent',
  'description',
])

let cachedDefaultRules: DefaultAppRulesDocument | undefined

function locateDefaultAppRulesUrl(): URL {
  const candidates = [
    new URL('../runtime/default-app-rules.json', import.meta.url),
    new URL('../../runtime/default-app-rules.json', import.meta.url),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error('computer-use-guard: shipped default-app-rules.json could not be located')
}

function validateStringList(list: readonly string[], field: string): void {
  for (let index = 0; index < list.length; index += 1) {
    const entry = list[index]
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw new Error(`computer-use-guard: "${field}[${index}]" must be a non-blank string`)
    }
  }
}

/** Copy a rule and its arrays so later edits of the source cannot change an accepted policy. */
function cloneAppRule(rule: GuardAppRule): GuardAppRule {
  return {
    ...rule,
    apps: [...rule.apps],
    ...(rule.modifiers === undefined ? {} : { modifiers: [...rule.modifiers] }),
    ...(rule.forbiddenModifiers === undefined
      ? {}
      : { forbiddenModifiers: [...rule.forbiddenModifiers] }),
    ...(rule.rolePatterns === undefined ? {} : { rolePatterns: [...rule.rolePatterns] }),
    ...(rule.titlePatterns === undefined ? {} : { titlePatterns: [...rule.titlePatterns] }),
  }
}

function validateAppRules(rules: readonly GuardAppRule[], field: string): void {
  const seenIds = new Set<string>()
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index]
    if (rule === undefined) continue
    for (const key of Object.keys(rule)) {
      if (!KNOWN_RULE_KEYS.has(key)) {
        throw new Error(`computer-use-guard: unknown rule key "${field}[${index}].${key}"`)
      }
    }
    if (rule.id.trim().length === 0) {
      throw new Error(`computer-use-guard: "${field}[${index}].id" must be a non-blank string`)
    }
    if (seenIds.has(rule.id)) {
      throw new Error(`computer-use-guard: duplicate app rule id "${rule.id}"`)
    }
    seenIds.add(rule.id)
    if (rule.apps.length === 0) {
      throw new Error(`computer-use-guard: "${field}[${index}].apps" must contain at least one app pattern`)
    }
    validateStringList(rule.apps, `${field}[${index}].apps`)
    if (!GUARD_ACTION_KINDS.includes(rule.action)) {
      throw new Error(`computer-use-guard: "${field}[${index}].action" is not a valid CUA input action`)
    }
    if (!GUARD_APP_RULE_INTENTS.includes(rule.intent)) {
      throw new Error(`computer-use-guard: "${field}[${index}].intent" is not a valid app rule intent`)
    }
    if (rule.key !== undefined && rule.key.trim().length === 0) {
      throw new Error(`computer-use-guard: "${field}[${index}].key" must be non-blank when set`)
    }
    if (rule.modifiers !== undefined) validateStringList(rule.modifiers, `${field}[${index}].modifiers`)
    if (rule.forbiddenModifiers !== undefined) {
      validateStringList(rule.forbiddenModifiers, `${field}[${index}].forbiddenModifiers`)
    }
    if (rule.rolePatterns !== undefined) validateStringList(rule.rolePatterns, `${field}[${index}].rolePatterns`)
    if (rule.titlePatterns !== undefined) validateStringList(rule.titlePatterns, `${field}[${index}].titlePatterns`)
    if (rule.description.trim().length === 0) {
      throw new Error(`computer-use-guard: "${field}[${index}].description" must be a non-blank string`)
    }
  }
}

/**
 * Load and validate the shipped versioned default app-rules bundle (`runtime/default-app-rules.json`).
 * @returns validated immutable {@link DefaultAppRulesDocument}.
 */
export function loadDefaultAppRules(): DefaultAppRulesDocument {
  if (cachedDefaultRules !== undefined) return cachedDefaultRules
  const url = locateDefaultAppRulesUrl()
  const raw: unknown = JSON.parse(readFileSync(url, 'utf8'))
  const parsed = defaultAppRulesDocumentSchema(raw as DefaultAppRulesDocument)
  validateAppRules(parsed.rules, 'defaultAppRules.rules')
  cachedDefaultRules = {
    version: parsed.version,
    rules: parsed.rules.map(cloneAppRule),
  }
  return cachedDefaultRules
}

function defaultCommitVocabularyCopy(): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(DEFAULT_COMMIT_VOCABULARY).map(([locale, terms]) => [locale, [...terms]]),
  )
}

/** Validated Schemastery configuration schema for `computer-use-guard`. */
export const Config: z<ConfigInput, Config> = z.object({
  orsusAppIdentities: z.array(z.string().min(1)).default([...DEFAULT_ORSUS_APP_IDENTITIES]),
  passwordManagerIdentities: z.array(z.string().min(1)).default([...DEFAULT_PASSWORD_MANAGER_IDENTITIES]),
  osSecurityPaneIdentifiers: z.array(z.string().min(1)).default([...DEFAULT_OS_SECURITY_PANE_IDENTIFIERS]),
  osSettingsAppIdentities: z.array(z.string().min(1)).default([...DEFAULT_OS_SETTINGS_APP_IDENTITIES]),
  osSecurityPaneKeywords: z.array(z.string().min(1)).default([...DEFAULT_OS_SECURITY_PANE_KEYWORDS]),
  secureFieldRoles: z.array(z.string().min(1)).default([...DEFAULT_SECURE_FIELD_ROLES]),
  paymentVocabulary: z.array(z.string().min(1)).default([...DEFAULT_PAYMENT_VOCABULARY]),
  captchaVocabulary: z.array(z.string().min(1)).default([...DEFAULT_CAPTCHA_VOCABULARY]),
  guardSettingsVocabulary: z.array(z.string().min(1)).default([...DEFAULT_GUARD_SETTINGS_VOCABULARY]),
  commitVocabulary: z.dict(z.array(z.string().min(1))).default(defaultCommitVocabularyCopy()),
  popupInstallVocabulary: z.array(z.string().min(1)).default([...DEFAULT_POPUP_INSTALL_VOCABULARY]),
  appRules: z.array(appRuleSchema).default([...loadDefaultAppRules().rules]),
  untrustedRecipientReason: z.string().min(1).default(DEFAULT_UNTRUSTED_RECIPIENT_REASON),
  matchCurrentProcessPid: z.boolean().default(true),
  defaultFullAutonomy: z.boolean().default(false),
  cropMarginPoints: z.number().min(0).default(48),
})

/**
 * Enforce strict load-time configuration invariants beyond Schemastery defaults: reject unknown keys,
 * blank strings, empty locale keys, or duplicate app rule ids so misconfiguration fails loud at startup.
 * @param config - schema-parsed configuration object.
 * @throws Error when any key, list entry, locale map, or app rule violates load-time invariants.
 */
export function validateConfigAtLoad(config: Config): void {
  for (const key of Object.keys(config)) {
    if (!KNOWN_TOP_KEYS.has(key)) {
      throw new Error(`computer-use-guard: unknown config key "${key}"`)
    }
  }
  validateStringList(config.orsusAppIdentities, 'orsusAppIdentities')
  validateStringList(config.passwordManagerIdentities, 'passwordManagerIdentities')
  validateStringList(config.osSecurityPaneIdentifiers, 'osSecurityPaneIdentifiers')
  validateStringList(config.osSettingsAppIdentities, 'osSettingsAppIdentities')
  validateStringList(config.osSecurityPaneKeywords, 'osSecurityPaneKeywords')
  validateStringList(config.secureFieldRoles, 'secureFieldRoles')
  validateStringList(config.paymentVocabulary, 'paymentVocabulary')
  validateStringList(config.captchaVocabulary, 'captchaVocabulary')
  validateStringList(config.guardSettingsVocabulary, 'guardSettingsVocabulary')
  validateStringList(config.popupInstallVocabulary, 'popupInstallVocabulary')
  for (const [locale, terms] of Object.entries(config.commitVocabulary)) {
    if (locale.trim().length === 0) {
      throw new Error('computer-use-guard: "commitVocabulary" locale keys must be non-blank')
    }
    validateStringList(terms, `commitVocabulary.${locale}`)
  }
  validateAppRules(config.appRules, 'appRules')
  if (config.untrustedRecipientReason.trim().length === 0) {
    throw new Error('computer-use-guard: "untrustedRecipientReason" must be a non-blank string')
  }
}

/**
 * Explicitly parse, validate, and freeze deployment configuration into a {@link ResolvedGuardConfig}.
 * Rejects unknown keys or malformed values immediately instead of applying hidden fallbacks at runtime.
 * @param input - optional partial configuration from `cordis.yml` or caller tests.
 * @param runtime - optional runtime overrides such as `currentProcessPid`.
 * @returns frozen resolved specification used by the classifier and waterfall guard.
 */
export function resolveConfig(
  input: ConfigInput = {},
  runtime: ResolveConfigRuntime = {},
): ResolvedGuardConfig {
  for (const key of Object.keys(input)) {
    if (!KNOWN_TOP_KEYS.has(key)) {
      throw new Error(`computer-use-guard: unknown config key "${key}"`)
    }
  }
  const parsed = Config(input)
  validateConfigAtLoad(parsed)
  const shipped = loadDefaultAppRules()
  const currentProcessPid = parsed.matchCurrentProcessPid
    ? (runtime.currentProcessPid ?? process.pid)
    : undefined
  if (currentProcessPid !== undefined && (!Number.isSafeInteger(currentProcessPid) || currentProcessPid <= 0)) {
    throw new Error('computer-use-guard: "currentProcessPid" must be a positive safe integer')
  }
  const frozenCommitVocabulary: Record<string, readonly string[]> = {}
  for (const [locale, terms] of Object.entries(parsed.commitVocabulary)) {
    frozenCommitVocabulary[locale] = Object.freeze([...terms])
  }
  return Object.freeze({
    orsusAppIdentities: Object.freeze([...parsed.orsusAppIdentities]),
    passwordManagerIdentities: Object.freeze([...parsed.passwordManagerIdentities]),
    osSecurityPaneIdentifiers: Object.freeze([...parsed.osSecurityPaneIdentifiers]),
    osSettingsAppIdentities: Object.freeze([...parsed.osSettingsAppIdentities]),
    osSecurityPaneKeywords: Object.freeze([...parsed.osSecurityPaneKeywords]),
    secureFieldRoles: Object.freeze([...parsed.secureFieldRoles]),
    paymentVocabulary: Object.freeze([...parsed.paymentVocabulary]),
    captchaVocabulary: Object.freeze([...parsed.captchaVocabulary]),
    guardSettingsVocabulary: Object.freeze([...parsed.guardSettingsVocabulary]),
    commitVocabulary: Object.freeze(frozenCommitVocabulary),
    popupInstallVocabulary: Object.freeze([...parsed.popupInstallVocabulary]),
    appRules: Object.freeze(parsed.appRules.map(rule => Object.freeze(cloneAppRule(rule)))),
    untrustedRecipientReason: parsed.untrustedRecipientReason,
    matchCurrentProcessPid: parsed.matchCurrentProcessPid,
    defaultFullAutonomy: parsed.defaultFullAutonomy,
    cropMarginPoints: parsed.cropMarginPoints,
    appRulesVersion: shipped.version,
    currentProcessPid,
  })
}
