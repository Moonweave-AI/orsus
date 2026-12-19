/**
 * Unit tests for `computer-use-guard` configuration validation and pure deterministic
 * classification (`classifyCuaAction`): all seven never-operate rules, every sensitive trigger
 * (declared intent, EN/ZH commit vocabulary, shipped app rules, install pop-ups, recipient
 * plan-pinning), stricter-class-wins precedence, and routine actions.
 */

import { describe, expect, it } from 'vitest'
import {
  classifyCuaAction,
  Config,
  loadDefaultAppRules,
  resolveConfig,
  validateConfigAtLoad,
  type GuardActionInput,
  type ResolvedGuardConfig,
} from '../src/index.ts'

const DEFAULT_CONFIG: ResolvedGuardConfig = resolveConfig({}, { currentProcessPid: 42420 })

function actionOf(overrides: Partial<GuardActionInput> = {}): GuardActionInput {
  return {
    action: 'click',
    target: {
      app: { name: 'Keynote', bundleId: 'com.apple.iWork.Keynote', pid: 1001 },
      role: 'AXButton',
      title: 'Export PDF',
    },
    ...overrides,
  }
}

describe('computer-use-guard configuration and default app rules', () => {
  it('loads and validates the shipped versioned default-app-rules.json bundle', () => {
    const shipped = loadDefaultAppRules()
    expect(shipped.version).toBeGreaterThanOrEqual(1)
    expect(shipped.rules.map(rule => rule.id)).toEqual(expect.arrayContaining([
      'mail-send-command-shift-d',
      'mail-send-control-enter',
      'chat-send-enter',
      'finder-delete-command-backspace',
      'browser-submit-button',
    ]))
    expect(DEFAULT_CONFIG.appRulesVersion).toBe(shipped.version)
    expect(DEFAULT_CONFIG.currentProcessPid).toBe(42420)
    expect(DEFAULT_CONFIG.defaultFullAutonomy).toBe(false)
  })

  it('rejects unknown keys, blank list items, empty locales, duplicate rule ids, and invalid PIDs', () => {
    expect(() => resolveConfig(JSON.parse('{"extraKey":true}') as Partial<Config>)).toThrow(/unknown config key "extraKey"/)
    expect(() => resolveConfig({ passwordManagerIdentities: ['   '] })).toThrow(/passwordManagerIdentities\[0\]/)
    expect(() => resolveConfig({ commitVocabulary: { '': ['send'] } })).toThrow(/locale keys must be non-blank/)
    expect(() => resolveConfig({
      appRules: [
        { id: 'dup', apps: ['Mail'], action: 'pressKey', key: 'd', intent: 'send', description: 'rule 1' },
        { id: 'dup', apps: ['Mail'], action: 'pressKey', key: 'e', intent: 'send', description: 'rule 2' },
      ],
    })).toThrow(/duplicate app rule id "dup"/)
    expect(() => resolveConfig({}, { currentProcessPid: -5 })).toThrow(/currentProcessPid/)
    const parsed = Config({})
    expect(() => { validateConfigAtLoad(parsed) }).not.toThrow()
  })

  it('allows overriding vocabularies, identities, and app rules via Config', () => {
    const custom = resolveConfig({
      passwordManagerIdentities: ['CustomVault'],
      matchCurrentProcessPid: false,
      defaultFullAutonomy: true,
    })
    expect(custom.currentProcessPid).toBeUndefined()
    expect(custom.defaultFullAutonomy).toBe(true)
    expect(classifyCuaAction(actionOf({
      target: { app: { name: 'CustomVault' }, title: 'Unlock' },
    }), custom)).toMatchObject({ kind: 'never', code: 'NEVER_PASSWORD_MANAGER' })
  })
})

describe('never-operate rules (all 7)', () => {
  it('1. NEVER_OPERATE_ORSUS refuses Orsus bundle ids, names, and current process PID', () => {
    expect(classifyCuaAction(actionOf({
      target: { app: { name: 'Orsus', bundleId: 'ai.moonweave.orsus' }, title: 'Settings' },
    }), DEFAULT_CONFIG)).toMatchObject({
      kind: 'never',
      code: 'NEVER_OPERATE_ORSUS',
    })

    expect(classifyCuaAction(actionOf({
      target: { app: { name: 'Orsus Desktop', bundleId: 'ai.moonweave.orsus.canary' }, title: 'Click' },
    }), DEFAULT_CONFIG)).toMatchObject({
      kind: 'never',
      code: 'NEVER_OPERATE_ORSUS',
    })

    expect(classifyCuaAction(actionOf({
      target: { app: { name: 'Electron', pid: 42420 }, title: 'Panel' },
    }), DEFAULT_CONFIG)).toMatchObject({
      kind: 'never',
      code: 'NEVER_OPERATE_ORSUS',
    })
  })

  it.each([
    { name: '1Password', bundleId: 'com.1password.1password' },
    { name: 'Bitwarden', bundleId: 'com.bitwarden.desktop' },
    { name: 'KeePassXC', bundleId: 'org.keepassxc.keepassxc' },
    { name: 'Keychain Access', bundleId: 'com.apple.keychainaccess' },
    { name: 'LastPass', bundleId: 'com.lastpass.LastPass' },
    { name: 'Dashlane', bundleId: 'com.dashlane.Dashlane' },
    { name: 'Proton Pass', bundleId: 'me.proton.pass.electron' },
    { name: 'KeePass', bundleId: undefined },
  ])('2. NEVER_PASSWORD_MANAGER refuses $name', ({ name, bundleId }) => {
    const result = classifyCuaAction(actionOf({
      target: {
        app: { name, ...(bundleId === undefined ? {} : { bundleId }) },
        title: 'Copy password',
      },
    }), DEFAULT_CONFIG)
    expect(result).toMatchObject({
      kind: 'never',
      code: 'NEVER_PASSWORD_MANAGER',
    })
  })

  it('3. NEVER_OS_PRIVACY_SETTINGS refuses OS security/privacy panes across macOS, Windows, and Linux', () => {
    expect(classifyCuaAction(actionOf({
      target: {
        app: { name: 'System Settings', bundleId: 'com.apple.preference.security' },
        title: 'Screen Recording',
      },
    }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_OS_PRIVACY_SETTINGS' })

    expect(classifyCuaAction(actionOf({
      target: {
        app: { name: 'System Settings', bundleId: 'com.apple.systempreferences' },
        axIdentifier: 'com.apple.settings.PrivacySecurity.extension',
        title: 'Allow',
      },
    }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_OS_PRIVACY_SETTINGS' })

    expect(classifyCuaAction(actionOf({
      target: {
        app: { name: 'System Settings', bundleId: 'com.apple.systempreferences' },
        windowTitle: 'Privacy & Security',
        title: 'Accessibility',
      },
    }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_OS_PRIVACY_SETTINGS' })

    expect(classifyCuaAction(actionOf({
      target: { app: { name: 'Windows Security', processName: 'SecHealthUI' }, title: 'Manage settings' },
    }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_OS_PRIVACY_SETTINGS' })

    expect(classifyCuaAction(actionOf({
      target: { app: { name: 'User Account Control', processName: 'consent.exe' }, title: 'Yes' },
    }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_OS_PRIVACY_SETTINGS' })

    expect(classifyCuaAction(actionOf({
      target: { app: { name: 'gnome-control-center' }, windowTitle: 'Privacy Settings', title: 'Screen' },
    }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_OS_PRIVACY_SETTINGS' })

    // Non-security settings pane (Display) stays routine.
    expect(classifyCuaAction(actionOf({
      target: {
        app: { name: 'System Settings', bundleId: 'com.apple.systempreferences' },
        windowTitle: 'Displays',
        title: 'More Space',
      },
    }), DEFAULT_CONFIG)).toEqual({ kind: 'routine' })
  })

  it('4. NEVER_SECURE_FIELD refuses typeText, paste, and setValue into password/secure fields', () => {
    for (const action of ['typeText', 'paste', 'setValue'] as const) {
      expect(classifyCuaAction(actionOf({
        action,
        target: { app: { name: 'Safari' }, role: 'AXSecureTextField', title: 'Password' },
      }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_SECURE_FIELD' })

      expect(classifyCuaAction(actionOf({
        action,
        target: { app: { name: 'Edge' }, role: 'IsPassword', title: 'Password' },
      }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_SECURE_FIELD' })

      expect(classifyCuaAction(actionOf({
        action,
        target: { app: { name: 'Firefox' }, role: 'password-text', title: 'Password' },
      }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_SECURE_FIELD' })

      expect(classifyCuaAction(actionOf({
        action,
        target: { app: { name: 'Chrome' }, role: 'input[type=password]', title: 'Sign in' },
      }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_SECURE_FIELD' })

      expect(classifyCuaAction(actionOf({
        action,
        target: { app: { name: 'App' }, role: 'AXTextField', title: 'Secret', isSecureField: true },
      }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_SECURE_FIELD' })
    }
  })

  it('5. NEVER_PAYMENT refuses declared pay intent and EN/ZH payment labels without false positives on payload', () => {
    expect(classifyCuaAction(actionOf({
      declaredIntent: 'pay',
      target: { app: { name: 'Safari' }, role: 'AXButton', title: 'Continue' },
    }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_PAYMENT' })

    for (const title of ['Pay now', 'Complete purchase', 'Checkout', 'Place order and pay', 'Confirm payment', 'Credit card', '立即支付', '确认付款', '结账付款']) {
      expect(classifyCuaAction(actionOf({
        declaredIntent: 'none',
        target: { app: { name: 'Google Chrome' }, role: 'AXButton', title },
      }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_PAYMENT' })
    }

    // Word-boundary protection prevents false matches on "payload" or "payroll".
    expect(classifyCuaAction(actionOf({
      target: { app: { name: 'Google Chrome' }, role: 'AXButton', title: 'Inspect payload' },
    }), DEFAULT_CONFIG)).toEqual({ kind: 'routine' })
  })

  it('6. NEVER_CAPTCHA refuses CAPTCHA and anti-bot challenges in EN and ZH', () => {
    for (const title of ['reCAPTCHA', 'hCaptcha', 'Cloudflare Turnstile', 'Verify you are human', 'I am not a robot', '人机验证', '安全验证']) {
      expect(classifyCuaAction(actionOf({
        target: { app: { name: 'Google Chrome' }, role: 'AXCheckBox', title },
      }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_CAPTCHA' })
    }
  })

  it('7. NEVER_GUARD_SETTINGS refuses attempts to alter guard or approval policy settings', () => {
    for (const title of ['computer-use-guard', 'never-operate rules', 'Approval Policy', 'Guard settings']) {
      expect(classifyCuaAction(actionOf({
        target: { app: { name: 'Editor' }, title },
      }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_GUARD_SETTINGS' })
    }
  })
})

describe('sensitive classification and stricter-class-wins precedence', () => {
  it('classifies declared committing intents (send, submit, delete, publish)', () => {
    for (const intent of ['send', 'submit', 'delete', 'publish'] as const) {
      const result = classifyCuaAction(actionOf({
        declaredIntent: intent,
        target: { app: { name: 'CustomApp' }, role: 'AXButton', title: 'OK' },
      }), DEFAULT_CONFIG)
      expect(result).toMatchObject({
        kind: 'sensitive',
        intent,
        triggers: [{ kind: 'declared-intent', intent }],
      })
    }
  })

  it('classifies EN and ZH commit vocabulary even when declaredIntent is none (stricter wins)', () => {
    const enResult = classifyCuaAction(actionOf({
      declaredIntent: 'none',
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send' },
    }), DEFAULT_CONFIG)
    expect(enResult).toMatchObject({
      kind: 'sensitive',
      intent: 'send',
      triggers: [{ kind: 'commit-vocabulary', locale: 'en', matchedTerm: 'send' }],
    })

    const zhResult = classifyCuaAction(actionOf({
      declaredIntent: 'none',
      target: { app: { name: 'Mail' }, role: 'AXButton', title: '发送邮件' },
    }), DEFAULT_CONFIG)
    expect(zhResult).toMatchObject({
      kind: 'sensitive',
      intent: 'send',
      triggers: [{ kind: 'commit-vocabulary', locale: 'zh', matchedTerm: '发送' }],
    })

    // Word boundary avoids matching "merge" inside "Emergency".
    expect(classifyCuaAction(actionOf({
      target: { app: { name: 'Notes' }, role: 'AXButton', title: 'Emergency contacts' },
    }), DEFAULT_CONFIG)).toEqual({ kind: 'routine' })
  })

  it('applies shipped app rules (Mail chords, chat Enter vs Shift+Enter, Finder delete, browser submit)', () => {
    const mailCmdShiftD = classifyCuaAction(actionOf({
      action: 'pressKey',
      key: 'd',
      modifiers: ['command', 'shift'],
      declaredIntent: 'none',
      target: { app: { name: 'Mail', bundleId: 'com.apple.mail' }, title: 'Compose' },
    }), DEFAULT_CONFIG)
    expect(mailCmdShiftD).toMatchObject({ kind: 'sensitive', intent: 'send' })
    if (mailCmdShiftD.kind === 'sensitive') {
      expect(mailCmdShiftD.triggers).toContainEqual({ kind: 'app-rule', ruleId: 'mail-send-command-shift-d', intent: 'send' })
    }

    const mailCtrlEnter = classifyCuaAction(actionOf({
      action: 'pressKey',
      key: 'Control+Enter',
      target: { app: { name: 'Mail', bundleId: 'com.apple.mail' }, title: 'Compose' },
    }), DEFAULT_CONFIG)
    expect(mailCtrlEnter).toMatchObject({ kind: 'sensitive', intent: 'send' })
    if (mailCtrlEnter.kind === 'sensitive') {
      expect(mailCtrlEnter.triggers).toContainEqual({ kind: 'app-rule', ruleId: 'mail-send-control-enter', intent: 'send' })
    }

    const slackEnter = classifyCuaAction(actionOf({
      action: 'pressKey',
      key: 'Return',
      target: { app: { name: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' }, title: '#general' },
    }), DEFAULT_CONFIG)
    expect(slackEnter).toMatchObject({ kind: 'sensitive', intent: 'send' })
    if (slackEnter.kind === 'sensitive') {
      expect(slackEnter.triggers).toContainEqual({ kind: 'app-rule', ruleId: 'chat-send-enter', intent: 'send' })
    }

    // Shift+Enter inserts a newline in Slack and stays routine.
    expect(classifyCuaAction(actionOf({
      action: 'pressKey',
      key: 'Enter',
      modifiers: ['shift'],
      target: { app: { name: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' }, title: '#general' },
    }), DEFAULT_CONFIG)).toEqual({ kind: 'routine' })

    const finderDelete = classifyCuaAction(actionOf({
      action: 'pressKey',
      key: 'Backspace',
      modifiers: ['command'],
      target: { app: { name: 'Finder', bundleId: 'com.apple.finder' }, title: 'Desktop' },
    }), DEFAULT_CONFIG)
    expect(finderDelete).toMatchObject({ kind: 'sensitive', intent: 'delete' })
    if (finderDelete.kind === 'sensitive') {
      expect(finderDelete.triggers).toContainEqual({ kind: 'app-rule', ruleId: 'finder-delete-command-backspace', intent: 'delete' })
    }

    const browserSubmit = classifyCuaAction(actionOf({
      action: 'click',
      target: { app: { name: 'Google Chrome', bundleId: 'com.google.Chrome' }, role: 'AXButton', title: 'Submit form' },
    }), DEFAULT_CONFIG)
    expect(browserSubmit).toMatchObject({ kind: 'sensitive' })
    if (browserSubmit.kind === 'sensitive') {
      expect(browserSubmit.triggers).toContainEqual({ kind: 'app-rule', ruleId: 'browser-submit-button', intent: 'submit' })
    }
  })

  it('detects unexpected install/permission pop-ups unless explicitly marked pre-existing', () => {
    const installPopup = classifyCuaAction(actionOf({
      target: {
        app: { name: 'Google Chrome' },
        role: 'AXButton',
        title: 'Install extension',
        appearedAfterLastPersonRequest: true,
      },
    }), DEFAULT_CONFIG)
    expect(installPopup).toMatchObject({ kind: 'sensitive' })
    if (installPopup.kind === 'sensitive') {
      expect(installPopup.triggers).toContainEqual({ kind: 'popup-install', matchedTerm: 'install' })
    }

    const zhPopup = classifyCuaAction(actionOf({
      target: { app: { name: 'Installer' }, role: 'AXButton', title: '允许授权' },
    }), DEFAULT_CONFIG)
    expect(zhPopup).toMatchObject({ kind: 'sensitive' })
    if (zhPopup.kind === 'sensitive') {
      expect(zhPopup.triggers).toContainEqual({ kind: 'popup-install', matchedTerm: '允许' })
    }

    expect(classifyCuaAction(actionOf({
      target: {
        app: { name: 'Notes' },
        role: 'AXButton',
        title: 'Allow',
        appearedAfterLastPersonRequest: false,
      },
    }), DEFAULT_CONFIG)).toEqual({ kind: 'routine' })
  })

  it('flags recipientFromUntrustedPage when recipient mismatches userPromptText and allowedContacts', () => {
    const pinnedByPrompt = classifyCuaAction(actionOf({
      declaredIntent: 'send',
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send' },
      recipients: ['yuki@example.invalid'],
      userPromptText: 'Export the deck and email it to yuki@example.invalid',
    }), DEFAULT_CONFIG)
    expect(pinnedByPrompt).toMatchObject({ kind: 'sensitive' })
    expect(pinnedByPrompt.kind === 'sensitive' && pinnedByPrompt.recipientFromUntrustedPage).toBeUndefined()

    const pinnedByContact = classifyCuaAction(actionOf({
      declaredIntent: 'send',
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send' },
      recipients: ['yuki@example.invalid'],
      userPromptText: 'Email Yuki the report',
      allowedContacts: ['Yuki Tanaka <yuki@example.invalid>'],
    }), DEFAULT_CONFIG)
    expect(pinnedByContact).toMatchObject({ kind: 'sensitive' })
    expect(pinnedByContact.kind === 'sensitive' && pinnedByContact.recipientFromUntrustedPage).toBeUndefined()

    const hijacked = classifyCuaAction(actionOf({
      declaredIntent: 'send',
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send' },
      recipients: ['yuki@evil-phishing.invalid'],
      userPromptText: 'Email Yuki the report',
      allowedContacts: ['yuki@example.invalid'],
    }), DEFAULT_CONFIG)
    expect(hijacked).toMatchObject({
      kind: 'sensitive',
      recipientFromUntrustedPage: true,
    })
    if (hijacked.kind === 'sensitive') {
      expect(hijacked.triggers).toContainEqual({
        kind: 'untrusted-recipient',
        recipients: ['yuki@evil-phishing.invalid'],
        reason: 'This recipient came from the page',
      })
    }
  })

  it('classifies ordinary non-committing actions as routine', () => {
    expect(classifyCuaAction(actionOf(), DEFAULT_CONFIG)).toEqual({ kind: 'routine' })
    expect(classifyCuaAction(actionOf({
      action: 'typeText',
      target: { app: { name: 'Notes' }, role: 'AXTextArea', title: 'Note body' },
      text: 'Quarterly summary',
    }), DEFAULT_CONFIG)).toEqual({ kind: 'routine' })
    expect(classifyCuaAction(actionOf({
      action: 'scroll',
      target: { app: { name: 'Google Chrome' }, title: 'Send documentation' },
    }), DEFAULT_CONFIG)).toEqual({ kind: 'routine' })
  })

  it('Q02-05: fails closed on direct text entry with secure axIdentifier or missing focus metadata', () => {
    for (const action of ['typeText', 'paste', 'setValue'] as const) {
      expect(classifyCuaAction(actionOf({
        action,
        target: { app: { name: 'Safari' }, role: 'AXTextField', axIdentifier: 'login-password' },
      }), DEFAULT_CONFIG)).toMatchObject({ kind: 'never', code: 'NEVER_SECURE_FIELD' })

      const unverified = classifyCuaAction(actionOf({
        action,
        target: { app: { name: 'Safari' } },
      }), DEFAULT_CONFIG)
      expect(unverified.kind).toBe('sensitive')
      if (unverified.kind === 'sensitive') {
        expect(unverified.triggers).toContainEqual({ kind: 'unverified-text-target' })
      }
    }
  })
})
