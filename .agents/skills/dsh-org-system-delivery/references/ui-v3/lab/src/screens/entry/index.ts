/**
 * Entry area: first launch, account creation and sign-in, browser hand-off, password reset, session expiry,
 * Space member sign-in and the in-app desktop onboarding (flows A1–A7). Full-window screens use `chrome: 'none'`.
 */
import { registerScreen, type ScreenMeta, type ScreenDef } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { WelcomeScreen, KeyScreen } from './Welcome.tsx'
import { AuthScreen, HandoffScreen, ReturnScreen, ProfileScreen } from './Auth.tsx'
import { ForgotScreen, ReauthScreen, SpaceLoginScreen } from './Recovery.tsx'
import { FirstRunScreen, OnboardingScreen } from './Onboarding.tsx'
import './i18n.ts'

const ns = 'ui-settings-account (locales.ts: entry.*) / apps/desktop WelcomePage'
const W = 'apps/desktop/src/client/WelcomePage.tsx'
const A = 'packages/client/ui-settings-account/src/client/'
const def = (id: string, route: string, title: string, component: ScreenDef['component'], meta: Omit<ScreenMeta, 'i18nNs' | 'package'> & { package?: string }, extra: Partial<ScreenDef> = {}): void => {
  registerScreen({ id, route, area: 'entry', title, component, meta: { package: 'apps/desktop', i18nNs: ns, ...meta }, ...extra })
}

def('entry.welcome', '/entry/welcome', 'entry.title.welcome', WelcomeScreen, { flows: ['A1', 'A5'], slot: 'desktop welcome window', files: { change: [W, 'apps/desktop/renderer/welcome.css'], add: [] }, remotes: ['account.getProfile'], status: 'live', notes: 'Full-window split layout. Three choices; offline, expired-session and signed-out notices (?expired=1, ?signedout=1).' }, { chrome: 'none' })
def('entry.key', '/entry/key', 'entry.title.key', KeyScreen, { flows: ['A1'], slot: 'desktop welcome window#key', files: { change: [W], add: [] }, remotes: ['settings.update (provider)'], status: 'live', notes: 'Provider and model picker. Test connection loads the model list; custom endpoints without a list fall back to a model id field. Key is stored in the keychain.' }, { chrome: 'none' })
def('entry.sign-in', '/entry/sign-in', 'entry.title.signIn', AuthScreen, { flows: ['A2', 'A3'], slot: 'desktop welcome window#account', package: 'ui-settings-account', files: { change: [W, A + 'SignInDialog.tsx'], add: ['packages/client/ui-primitives/src/PasswordField.tsx (show/hide + strength meter)'] }, remotes: ['account.signInWithPassword', 'account.register', 'account.startOAuth', 'account.startSignIn', 'account.cancelSignIn'], status: 'live', notes: 'Sign in and Create account tabs. Test inputs: password "wrong" gives wrong-password, "locked" or 5 failures gives rate-limit with countdown, sim Offline gives the offline notice with retry, email starting "taken" is already registered.' }, { chrome: 'none', sampleRoute: '/entry/sign-in' })
def('entry.register', '/entry/sign-in?mode=register', 'entry.title.register', AuthScreen, { flows: ['A2'], slot: 'desktop welcome window#account', package: 'ui-settings-account', files: { change: [W, A + 'SignInDialog.tsx'], add: [] }, remotes: ['account.register'], status: 'live', notes: 'Same route as sign-in with ?mode=register; listed for the index.' }, { chrome: 'none', hidden: true })
def('entry.handoff', '/entry/handoff', 'entry.title.handoff', HandoffScreen, { flows: ['A2', 'A3', 'A7'], slot: 'desktop welcome window#handoff', files: { change: [W], add: [] }, remotes: ['account.startOAuth', 'account.cancelSignIn', 'account.watch'], status: 'live', notes: 'Waiting for the browser with copy-link fallback and cancel. The prototype-only strip simulates the browser result; otherwise it succeeds after 7 seconds.' }, { chrome: 'none' })
def('entry.return', '/entry/return', 'entry.title.return', ReturnScreen, { flows: ['A2', 'A3'], slot: 'platform web page (outside the app)', files: { change: [], add: ['apps/desktop/renderer/auth-return.html (or Platform page)'] }, remotes: [], status: 'be-gap', notes: 'The page the browser lands on: ?state=success|expired|denied|timeout. Success auto-closes. Lives on the Platform side; designed here.' }, { chrome: 'none', sampleRoute: '/entry/return?state=success' })
def('entry.profile', '/entry/profile', 'entry.title.profile', ProfileScreen, { flows: ['A2'], slot: 'desktop welcome window#profile', package: 'ui-settings-account', files: { change: [A + 'ProfileHome.tsx'], add: [] }, remotes: ['account.updateLocalProfile'], status: 'live', notes: 'Name, handle and avatar color after sign-up.' }, { chrome: 'none' })
def('entry.forgot', '/entry/forgot', 'entry.title.forgot', ForgotScreen, { flows: ['A4'], slot: 'desktop welcome window#forgot', files: { change: [W], add: [A + 'ForgotPassword.tsx'] }, remotes: ['account.requestPasswordReset', 'account.resetPassword'], status: 'be-gap', notes: 'Email, check inbox (resend cooldown), set new password (?step=email|sent|reset|expired|done). No Remote exists; sim "Host lacks method" shows the admin fallback copy.' }, { chrome: 'none' })
def('entry.reauth', '/entry/reauth', 'entry.title.reauth', ReauthScreen, { flows: ['A5'], slot: 'shell.overlay#reauth', package: 'ui-settings-account', files: { change: [A + 'AccountNotice.tsx', A + 'SignInDialog.tsx'], add: [A + 'ReauthSheet.tsx'] }, remotes: ['account.watch', 'account.signInWithPassword'], status: 'live', notes: 'Expiry banner and a re-auth sheet on top of the live screen; drafts and tabs are kept (the draft is read-only until signed in). ?sheet=1 opens it.' })
def('entry.space-login', '/entry/space-login', 'entry.title.spaceLogin', SpaceLoginScreen, { flows: ['A7'], slot: 'desktop welcome window#space', package: 'ui-space', files: { change: ['packages/client/ui-space/src/client/SpaceLogin.tsx'], add: [] }, remotes: ['space.login', 'space.loginSaml', 'space.spaceMemberSearch/localOwner'], status: 'live', notes: '?host=local shows the loopback auto-bind with no gate; otherwise a remote Host with name and password or SAML.' }, { chrome: 'none' })
def('entry.onboarding', '/entry/onboarding', 'entry.title.onboarding', OnboardingScreen, { flows: ['A1'], slot: 'shell.overlay#desktop-onboarding', package: 'ui-settings-account', files: { change: [A + 'DesktopOnboarding.tsx', A + 'OnboardingSurface.tsx', A + 'OnboardingWelcomeStep.tsx', A + 'OnboardingCreditStep.tsx', A + 'OnboardingPurposeStep.tsx', A + 'OnboardingProcessStep.tsx'], add: ['packages/client/ui-primitives/src/SplitLayout.tsx'] }, remotes: ['account.ackBonusNotified', 'settings.update'], status: 'live', notes: 'Split layout: brand panel with vertical stepper, form right. ?step=welcome|credit|purpose|process|done. Key users see their provider instead of credit.' }, { chrome: 'none' })
def('entry.first-run', '/entry/first-run', 'entry.title.firstRun', FirstRunScreen, { flows: ['A1'], slot: 'main#home', package: 'client-ui-home-inbox', files: { change: [], add: ['packages/experimental/client-ui-home-inbox/src/FirstRunChecklist.tsx'] }, remotes: [], status: 'ui-gap', notes: 'Home preview with the first-run checklist (exported as FirstRunChecklist from screens/entry/Onboarding.tsx so Home can embed it). Items complete from real state.' })

registerFlow({ id: 'A1', area: 'A', title: { en: 'First launch and onboarding', zh: '首次启动与引导' }, steps: [
  { route: '/entry/welcome', caption: { en: 'First launch: the welcome window offers sign in, create account, or your own API key.', zh: '首次启动：欢迎窗口提供登录、创建账号或使用自己的 API 密钥。' }, setup: (a) => { a.dev.enterFirstRun(); a.entry.reset() } },
  { route: '/entry/key', caption: { en: 'Own-key path: pick a provider, test the key, choose a default model.', zh: '自有密钥路径：选择服务商，测试密钥，选择默认模型。' } },
  { route: '/entry/onboarding?step=welcome', caption: { en: 'In the app, onboarding starts: a calm brand panel with the stepper, the form on the right.', zh: '进入应用后开始引导：左侧是平静的品牌面板和步骤条，右侧是表单。' } },
  { route: '/entry/onboarding?step=purpose', caption: { en: 'Choose a purpose. Continue stays off until you pick one.', zh: '选择用途。选定之前“继续”保持不可用。' } },
  { route: '/entry/onboarding?step=process', caption: { en: 'Choose how much of the agent’s process to show.', zh: '选择要显示多少智能体的过程。' } },
  { route: '/entry/onboarding?step=done', caption: { en: 'Done: a summary, then Go to Home.', zh: '完成：查看摘要，然后前往首页。' } },
  { route: '/entry/first-run', caption: { en: 'Home opens with a first-run checklist that completes from real activity.', zh: '首页带着首次使用清单打开，随真实操作逐项完成。' } },
] })
registerFlow({ id: 'A2', area: 'A', title: { en: 'Create account and browser hand-off', zh: '创建账号与浏览器跳转' }, steps: [
  { route: '/entry/sign-in?mode=register', caption: { en: 'Create account: email and password with a strength meter, or Google, GitHub or Apple.', zh: '创建账号：邮箱加密码（带强度提示），或使用 Google、GitHub、Apple。' }, setup: (a) => { a.dev.enterFirstRun(); a.entry.reset() } },
  { route: '/entry/handoff?provider=google', caption: { en: 'Browser hand-off with a copy-link fallback. Cancel returns here.', zh: '跳转浏览器，并提供复制链接作为备选。取消即可返回。' }, setup: (a) => { void a.accountFlow.startSignIn('google', 'register') } },
  { route: '/entry/return?state=success', caption: { en: 'The browser return page: success closes itself.', zh: '浏览器返回页：成功后自动关闭。' } },
  { route: '/entry/return?state=expired', caption: { en: 'Expired link state.', zh: '链接过期状态。' } },
  { route: '/entry/return?state=denied', caption: { en: 'Access denied state.', zh: '访问被拒绝状态。' } },
  { route: '/entry/return?state=timeout', caption: { en: 'Timeout state.', zh: '超时状态。' } },
  { route: '/entry/profile', caption: { en: 'Back in the app: choose a name and avatar color.', zh: '回到应用：设置名称和头像颜色。' }, setup: async (a) => { await a.accountFlow.register({ email: 'new.user@example.com', password: 'Maple-Tree-2026' }) } },
] })
registerFlow({ id: 'A3', area: 'A', title: { en: 'Sign in and its errors', zh: '登录与各种错误' }, steps: [
  { route: '/entry/sign-in', caption: { en: 'Sign in. Try password "wrong" for the wrong-password error.', zh: '登录。输入密码 “wrong” 可看到密码错误提示。' }, setup: (a) => { a.entry.reset() } },
  { route: '/entry/sign-in?email=lin@moonloom.dev&pw=locked', caption: { en: 'Password "locked" (or five failures) shows the rate-limit lock with a countdown.', zh: '密码 “locked”（或连续失败五次）会显示带倒计时的频率限制。' } },
  { route: '/entry/handoff?provider=github', caption: { en: 'Provider sign-in waits for the browser; Cancel stops it without changes.', zh: '服务商登录会等待浏览器；取消不会产生任何改动。' }, setup: (a) => { void a.accountFlow.startSignIn('github', 'login') } },
] })
registerFlow({ id: 'A4', area: 'A', title: { en: 'Forgot password', zh: '忘记密码' }, steps: [
  { route: '/entry/forgot', caption: { en: 'Enter your email. Needs backend: no reset Remote exists today.', zh: '输入邮箱。需要后端：目前没有重置密码的 Remote。' } },
  { route: '/entry/forgot?step=sent', caption: { en: 'Check your inbox, with a resend cooldown.', zh: '请查收邮件，重发有冷却时间。' } },
  { route: '/entry/forgot?step=reset', caption: { en: 'Choose a new password with the strength meter.', zh: '设置新密码，带强度提示。' } },
  { route: '/entry/forgot?step=done', caption: { en: 'Password updated. Back to sign in.', zh: '密码已更新，返回登录。' } },
] })
registerFlow({ id: 'A5', area: 'A', title: { en: 'Session expiry and sign out', zh: '登录过期与退出登录' }, steps: [
  { route: '/entry/reauth', caption: { en: 'The session expired. A banner appears; your draft stays on screen.', zh: '登录已过期。出现提示条，草稿保持在屏幕上。' }, setup: async (a) => { a.dev.resetDemo(); await a.accountFlow.signIn({ email: 'lin@moonloom.dev', password: 'secret1' }); a.accountFlow.expireSession() } },
  { route: '/entry/reauth?sheet=1', caption: { en: 'Re-authenticate in a sheet. Nothing you were doing is lost.', zh: '在抽屉里重新登录，你正在做的事一件都不会丢。' } },
  { route: '/settings/account', caption: { en: 'Sign out from Account: a confirmation explains what is kept, then you return to Welcome.', zh: '在“账号”里退出登录：确认框说明会保留什么，随后回到欢迎页。' } },
  { route: '/entry/welcome?signedout=1', caption: { en: 'Welcome again, with a signed-out notice.', zh: '再次来到欢迎页，并显示已退出登录的提示。' } },
] })
registerFlow({ id: 'A7', area: 'A', title: { en: 'Space member sign-in', zh: 'Space 成员登录' }, steps: [
  { route: '/entry/space-login', caption: { en: 'Remote Host: sign in with the member name and password your admin created, or SSO.', zh: '远程 Host：使用管理员创建的成员名称和密码登录，或使用 SSO。' } },
  { route: '/entry/space-login?host=local', caption: { en: 'This computer: the local owner is bound automatically. No sign-in gate.', zh: '这台电脑：自动绑定本地所有者，没有登录门槛。' } },
] })
