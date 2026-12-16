/**
 * Locale-owned English and Chinese copy for `@moonweaveai/orsus-experimental-client-ui-screen-bar`.
 * Every visible label, accessible name, tooltip, keycap, permission status, and privacy notice lives here.
 * @module @moonweaveai/orsus-experimental-client-ui-screen-bar/client/locales
 */

import type {} from '@moonweaveai/orsus-client-ui-slots'

/** Locale dictionary namespace registered with `ctx.locale`. */
export const NS = 'screen-bar'

/** Supported UI locales for the standalone floating bar renderer. */
export type ScreenBarLocaleId = 'en' | 'zh'

/** Chinese dictionary and canonical key source. */
export const zh = {
  'bar.dialogReady': '使用你的屏幕',
  'bar.dialogActive': '{agent} 正在使用你的屏幕',
  'bar.toolbar': '全屏操作',
  'bar.gripLabel': '拖动控制栏到屏幕顶部的左、中、右',
  'bar.gripLeft': '左',
  'bar.gripCenter': '中',
  'bar.gripRight': '右',
  'bar.placeholderListening': '在听… 说出或输入要 {agent} 做的事',
  'bar.placeholderTyping': '输入要 {agent} 做的事',
  'bar.placeholderSteer': '输入以转向 {agent}…',
  'bar.send': '发送',
  'bar.close': '关闭（连按两次 Esc）',
  'bar.closeFinished': '关闭',
  'bar.stop': '停止（连按两次 Esc）',
  'bar.pause': '暂停并接管',
  'bar.hide': '隐藏（{shortcut}）',
  'bar.showInOrsus': '在 Orsus 中查看',
  'bar.howItWorksButton': '使用说明与权限',
  'bar.useVoice': '改用语音（⌘D）',
  'bar.micListening': '正在听 · 点按停止',
  'bar.micMuted': '已停止聆听 · 点按开始',
  'bar.micTitle': '⌘D 切换语音和打字，长按讲话',
  'bar.waveformLabel': '实时语音音量',
  'bar.cloudSpeechBadge': '云端语音',
  'bar.cloudSpeechTitle': '当前使用云端语音识别：{provider}',
  'bar.speculativeBadge': '正在预备…',
  'bar.readyHint': '直接说就行 · ⌘D 打字 · 连按两次 Esc 关闭',
  'bar.suggestionTeach': '教我怎么把这份幻灯片导出成 PDF',
  'bar.suggestionDo': '把 Q4 幻灯片导出成 PDF 发给 Yuki',
  'bar.speakerYou': '你',
  'bar.starting': '开始…',
  'bar.continuing': '继续…',
  'bar.stepCount': '第 {count} 步',
  'bar.escOnceHint': '再按一次 Esc 停止',
  'bar.teachingHeader': '分步指引',
  'bar.teachingDoIt': '帮我执行…',
  'bar.teachingGotIt': '知道了',
  'bar.teachingStepNumber': '步骤 {n}',
  'bar.pausedControl': '由你操作 · 鼠标停下后 {agent} 继续',
  'bar.pausedPinned': '由你操作 · {agent} 已暂停',
  'bar.pausedCountdown': '{seconds} 秒后继续',
  'bar.stayPaused': '保持暂停',
  'bar.resume': '继续',
  'bar.reviewBarTitle': '发送前请你确认',
  'bar.reviewCardGroup': '发送前确认',
  'bar.reviewCropAlt': '{target} 的目标区域放大预览',
  'bar.reviewWhatGoesOut': '将发出的内容（智能体摘要）',
  'bar.reviewRecipients': '收件人',
  'bar.reviewAttachment': '附件',
  'bar.reviewUntrustedRecipient': '此收件人来自屏幕或网页内容，请仔细核对',
  'bar.reviewAllow': '允许',
  'bar.reviewDeny': '拒绝',
  'bar.reviewIllDoIt': '我来操作',
  'bar.reviewDetails': '详情',
  'bar.reviewLocked': '只有 {agent} 的所有者或管理员能批准，已通知对方。',
  'bar.reviewLockedAs': '你以 {viewer} 的身份查看。只有 {agent} 的所有者或管理员能批准，已通知对方。',
  'bar.reviewEscHint': 'Esc 不会自动批准或拒绝此确认',
  'bar.finishedDone': '已完成',
  'bar.finishedStopped': '已停止 · 不会重试',
  'bar.finishedFailed': '任务未能完成',
  'bar.openConversation': '打开对话',
  'bar.newTask': '新任务',
  'bar.collapseOrb': '折叠为悬浮球',
  'bar.orbShow': '显示控制栏（{shortcut}）· {agent}',
  'bar.shortcutAllow': '⌘↵',
  'bar.shortcutDeny': 'D',
  'bar.shortcutVoice': '⌘D',
  'bar.shortcutToggleDefault': '⌃⌥Space',
  'bar.voiceError': '语音暂不可用：{message}',
  'intro.title': '在你的屏幕上使用 Orsus',
  'intro.subtitle': '{agent} 能看到你的屏幕，用自己的光标在你眼前操作。说话或打字都可以。',
  'intro.permissionsHeading': '系统权限',
  'intro.permissionsRefreshing': '正在实时检测权限状态…',
  'intro.perm.screen-recording.label': '屏幕录制',
  'intro.perm.screen-recording.why': '用来看到你的屏幕',
  'intro.perm.accessibility.label': '辅助功能',
  'intro.perm.accessibility.why': '用来点击和输入',
  'intro.perm.input-monitoring.label': '输入监控',
  'intro.perm.input-monitoring.why': '用来在你操作键盘或鼠标时立即暂停接管',
  'intro.perm.microphone.label': '麦克风（可选）',
  'intro.perm.microphone.why': '用来听你说话；只打字可以跳过',
  'intro.status.granted': '已允许',
  'intro.status.not-required': '无需授权',
  'intro.status.denied': '需要开启',
  'intro.status.not-determined': '未授权',
  'intro.status.restricted': '受限制',
  'intro.status.unknown': '未知',
  'intro.action.allow': '允许',
  'intro.action.openSettings': '打开系统设置',
  'intro.action.recheck': '重新检查',
  'intro.tip.voice': '直接说。你还没说完它就会开始；⌘D 改为打字。',
  'intro.tip.takeover': '动一下鼠标就由你接管；鼠标停下后它继续。',
  'intro.tip.review': '发送或删除之前，它会停下来等你确认。',
  'intro.tip.keys': '连按两次 Esc 停止；⌃⌥Space 隐藏或显示栏。',
  'intro.privacy': 'Orsus 只在对话中保留操作步骤，不保存屏幕录像或语音。',
  'intro.notNow': '以后再说',
  'intro.start': '开始',
  'intro.missingRequiredNotice': '请先允许必需的系统权限，然后再开始使用。',
  'intro.showAgain': '再次查看使用说明',
} as const

/** Closed union of translation keys for `@moonweaveai/orsus-experimental-client-ui-screen-bar`. */
export type ScreenBarKey = keyof typeof zh

/** English dictionary matching the complete key set of {@link zh}. */
export const en: Record<ScreenBarKey, string> = {
  'bar.dialogReady': 'Use your screen',
  'bar.dialogActive': '{agent} is using your screen',
  'bar.toolbar': 'Full screen controls',
  'bar.gripLabel': 'Drag the bar to the top left, center, or right',
  'bar.gripLeft': 'Left',
  'bar.gripCenter': 'Center',
  'bar.gripRight': 'Right',
  'bar.placeholderListening': 'Listening… say or type what {agent} should do',
  'bar.placeholderTyping': 'Type what {agent} should do',
  'bar.placeholderSteer': 'Type to steer {agent}…',
  'bar.send': 'Send',
  'bar.close': 'Close (Esc twice)',
  'bar.closeFinished': 'Dismiss',
  'bar.stop': 'Stop (Esc twice)',
  'bar.pause': 'Pause and take over',
  'bar.hide': 'Hide ({shortcut})',
  'bar.showInOrsus': 'Show in Orsus',
  'bar.howItWorksButton': 'How it works & permissions',
  'bar.useVoice': 'Use voice (⌘D)',
  'bar.micListening': 'Listening · click to stop',
  'bar.micMuted': 'Not listening · click to listen',
  'bar.micTitle': '⌘D switches voice and typing; hold to talk',
  'bar.waveformLabel': 'Live microphone level',
  'bar.cloudSpeechBadge': 'Cloud speech',
  'bar.cloudSpeechTitle': 'Active cloud speech provider: {provider}',
  'bar.speculativeBadge': 'Preparing…',
  'bar.readyHint': 'Or just talk · ⌘D to type · Esc twice to close',
  'bar.suggestionTeach': 'Show me how to export this deck as a PDF',
  'bar.suggestionDo': 'Export the Q4 deck as a PDF and send it to Yuki',
  'bar.speakerYou': 'You',
  'bar.starting': 'Starting…',
  'bar.continuing': 'Continuing…',
  'bar.stepCount': 'Step {count}',
  'bar.escOnceHint': 'Press Esc again to stop',
  'bar.teachingHeader': 'Annotated steps',
  'bar.teachingDoIt': 'Do it, and …',
  'bar.teachingGotIt': 'Got it',
  'bar.teachingStepNumber': 'Step {n}',
  'bar.pausedControl': "You're in control · {agent} continues when the mouse stops",
  'bar.pausedPinned': "You're in control · {agent} paused",
  'bar.pausedCountdown': 'Continues in {seconds} s',
  'bar.stayPaused': 'Stay paused',
  'bar.resume': 'Resume',
  'bar.reviewBarTitle': 'Review before sending',
  'bar.reviewCardGroup': 'Review before sending',
  'bar.reviewCropAlt': 'Zoomed preview of {target}',
  'bar.reviewWhatGoesOut': 'What goes out (agent summary)',
  'bar.reviewRecipients': 'Recipients',
  'bar.reviewAttachment': 'Attachment',
  'bar.reviewUntrustedRecipient': 'This recipient came from the page or screen; verify carefully',
  'bar.reviewAllow': 'Allow',
  'bar.reviewDeny': 'Deny',
  'bar.reviewIllDoIt': "I'll do it",
  'bar.reviewDetails': 'Details',
  'bar.reviewLocked': 'Only {agent}’s owner or an admin can approve; they were notified.',
  'bar.reviewLockedAs': 'You are viewing as {viewer}. Only {agent}’s owner or an admin can approve; they were notified.',
  'bar.reviewEscHint': 'Esc never approves or denies this review',
  'bar.finishedDone': 'Finished',
  'bar.finishedStopped': 'Stopped · nothing is retried',
  'bar.finishedFailed': 'Task could not finish',
  'bar.openConversation': 'Open conversation',
  'bar.newTask': 'New task',
  'bar.collapseOrb': 'Collapse to orb',
  'bar.orbShow': 'Show the bar ({shortcut}) · {agent}',
  'bar.shortcutAllow': '⌘↵',
  'bar.shortcutDeny': 'D',
  'bar.shortcutVoice': '⌘D',
  'bar.shortcutToggleDefault': '⌃⌥Space',
  'bar.voiceError': 'Voice unavailable: {message}',
  'intro.title': 'Use Orsus on your screen',
  'intro.subtitle': '{agent} sees your screen and works with its own cursor while you watch. Speak or type.',
  'intro.permissionsHeading': 'System permissions',
  'intro.permissionsRefreshing': 'Checking permissions live…',
  'intro.perm.screen-recording.label': 'Screen Recording',
  'intro.perm.screen-recording.why': 'To see your screen',
  'intro.perm.accessibility.label': 'Accessibility',
  'intro.perm.accessibility.why': 'To click and type',
  'intro.perm.input-monitoring.label': 'Input Monitoring',
  'intro.perm.input-monitoring.why': 'To detect your keys and mouse and pause immediately',
  'intro.perm.microphone.label': 'Microphone (optional)',
  'intro.perm.microphone.why': 'To hear you; skip it to type only',
  'intro.status.granted': 'Allowed',
  'intro.status.not-required': 'Not required',
  'intro.status.denied': 'Needs access',
  'intro.status.not-determined': 'Not granted',
  'intro.status.restricted': 'Restricted',
  'intro.status.unknown': 'Unknown',
  'intro.action.allow': 'Allow',
  'intro.action.openSettings': 'Open Settings',
  'intro.action.recheck': 'Re-check',
  'intro.tip.voice': "Just talk. It starts while you're still speaking; ⌘D to type.",
  'intro.tip.takeover': 'Move the mouse to take over; it continues when the mouse stops.',
  'intro.tip.review': 'Before sending or deleting, it stops for your review.',
  'intro.tip.keys': 'Esc twice stops; ⌃⌥Space hides or shows the bar.',
  'intro.privacy': 'Orsus keeps the steps in the conversation, not recordings of your screen or voice.',
  'intro.notNow': 'Not now',
  'intro.start': 'Start',
  'intro.missingRequiredNotice': 'Grant the required system permissions above before starting.',
  'intro.showAgain': 'Show onboarding again',
}

/** Interpolation values accepted by {@link ScreenBarTranslate}. */
export type ScreenBarTranslateParams = Readonly<Record<string, string | number>>

/** Typed translation lookup matching the client `t` seat contract. */
export type ScreenBarTranslate = (key: ScreenBarKey, params?: ScreenBarTranslateParams) => string

/**
 * Create a standalone typed translator for the floating screen bar window or unit tests.
 * @param locale - Active UI locale (`'en'` or `'zh'`).
 * @returns Translation function interpolating `{token}` placeholders from the typed dictionary.
 */
export function createScreenBarTranslator(locale: ScreenBarLocaleId = 'en'): ScreenBarTranslate {
  const table = locale === 'zh' ? zh : en
  return (key, params) => {
    const template = table[key]
    if (params === undefined) return template
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
      const value = params[name]
      return value === undefined ? match : String(value)
    })
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    'screen-bar': ScreenBarKey
  }
}
