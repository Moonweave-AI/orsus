import type { AccountAuthIntent, AccountOAuthProvider, AccountView, ConfigureOAuthClientInput, SignInAttemptId } from '@moonweaveai/orsus-account/types'
/** Localized welcome copy and write-only credential actions. */

import { contextBridge, ipcRenderer } from 'electron'
import { desktopClientVersion } from './client-metadata.ts'
import { resolveDesktopLocale } from './locale.ts'
import { WELCOME_IPC, type WelcomeApi, type WelcomeModel, type WelcomeNotice, type WelcomeProfileStart, type WelcomeProvider, type WelcomeSaveResult } from './welcome-api.ts'

const prefix = '--orsus-welcome-locale='
const locale = process.argv.find(argument => argument.startsWith(prefix))?.slice(prefix.length)
if (locale === undefined) throw new Error('desktop welcome: missing window locale')
const api: WelcomeApi = {
  ...resolveDesktopLocale(locale),
  buildVersion: desktopClientVersion(),
  analytics: async (eventName, attributes) => {
    if (await api.analyticsEnabled()) await ipcRenderer.invoke(WELCOME_IPC.analytics, eventName, attributes)
  },
  analyticsEnabled: () => ipcRenderer.invoke(WELCOME_IPC.analyticsEnabled) as Promise<boolean>,
  takeNotice: () => ipcRenderer.invoke(WELCOME_IPC.takeNotice) as Promise<WelcomeNotice | undefined>,
  getAccountState: () => ipcRenderer.invoke(WELCOME_IPC.getState) as Promise<AccountView>,
  startSignIn: () => ipcRenderer.invoke(WELCOME_IPC.start) as Promise<AccountView>,
  register: (email: string, password: string) => ipcRenderer.invoke(WELCOME_IPC.register, email, password) as Promise<AccountView>,
  signInWithPassword: (email: string, password: string) => ipcRenderer.invoke(WELCOME_IPC.password, email,
    password) as Promise<AccountView>,
  requestPasswordReset: email => ipcRenderer.invoke(WELCOME_IPC.requestReset, email) as Promise<number>,
  resetPassword: (token, password) => ipcRenderer.invoke(WELCOME_IPC.resetPassword, token, password) as Promise<void>,
  startOAuth: (provider: AccountOAuthProvider, intent: AccountAuthIntent) => ipcRenderer.invoke(WELCOME_IPC.oauth, provider,
    intent) as Promise<AccountView>,
  configureOAuthProvider: (input: ConfigureOAuthClientInput) => ipcRenderer.invoke(WELCOME_IPC.configureOAuth,
    input) as Promise<AccountView>,
  signInWithVerifiedToken: (provider: 'google' | 'github', token: string) => ipcRenderer.invoke(WELCOME_IPC.verifyToken,
    provider, token) as Promise<AccountView>,
  startDeviceFlow: (provider: 'github', clientId?: string) => ipcRenderer.invoke(WELCOME_IPC.startDeviceFlow, provider,
    clientId) as Promise<AccountView>,
  cancelSignIn: (id: SignInAttemptId) => ipcRenderer.invoke(WELCOME_IPC.cancel, id) as Promise<AccountView>,
  copySignInLink: (id: SignInAttemptId) => ipcRenderer.invoke(WELCOME_IPC.copyLink, id) as Promise<void>,
  reopenSignInLink: id => ipcRenderer.invoke(WELCOME_IPC.reopenLink, id) as Promise<void>,
  readProfile: () => ipcRenderer.invoke(WELCOME_IPC.readProfile) as Promise<WelcomeProfileStart>,
  readAccountPicture: () => ipcRenderer.invoke(WELCOME_IPC.readAccountPicture) as Promise<string | null>,
  finishProfile: change => ipcRenderer.invoke(WELCOME_IPC.finishProfile, change) as Promise<void>,
  onAccountState: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, state: AccountView): void =>{  listener(state) }
    ipcRenderer.on(WELCOME_IPC.state, receive)
    return () => { ipcRenderer.removeListener(WELCOME_IPC.state, receive) }
  },
  listProviders: () => ipcRenderer.invoke(WELCOME_IPC.providers) as Promise<readonly WelcomeProvider[]>,
  listModels: (providerId: string, apiKey: string) => ipcRenderer.invoke(WELCOME_IPC.models, providerId,
    apiKey) as Promise<readonly WelcomeModel[]>,
  saveApiKey: (providerId: string, value: string, modelId?: string) => ipcRenderer.invoke(WELCOME_IPC.saveApiKey, providerId,
    value, modelId) as Promise<WelcomeSaveResult>,
  skip: () => ipcRenderer.invoke(WELCOME_IPC.skip) as Promise<void>,
}
contextBridge.exposeInMainWorld('orsusWelcome', api)
