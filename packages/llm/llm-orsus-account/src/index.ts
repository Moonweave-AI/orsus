/** Account-token authentication, the account model listing, and version gating for the Orsus account route. */
import type {} from '@moonweaveai/cordis-plugin-loader'
import type { Context } from '@moonweaveai/cordis'
import { ACCOUNT_QUOTA_EXCEEDED_CODE, APP_IDENTITY, LlmError, QUOTA_EXCEEDED_CODE } from '@moonweaveai/orsus-llm'
import type {} from '@moonweaveai/orsus-account'
import { launchEnvironmentOf } from '@moonweaveai/orsus-launch-environment'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { catalogModelInfo, registerOrsusProvider, requestModelListing, resolveAdapterOptions } from '@moonweaveai/orsus-llm-orsus'
import type { OrsusRequestAuth, ModelListing, ResolvedOrsusOptions } from '@moonweaveai/orsus-llm-orsus'
import { AccountModelCatalog } from './catalog.ts'
import type { CatalogView } from './catalog.ts'
import { Config, plainAccountOptions, resolveAccountOptions } from './config.ts'
import { resolveAccountCatalog } from './resolve-catalog.ts'
import type { AccountCatalog, CatalogRefusal } from './resolve-catalog.ts'

export { Config } from './config.ts'
export const name = 'llm-orsus-account'
export const inject = ['llm']

const PROVIDER = 'orsus-account'
/** Header carrying the account token on Messages, Files, and model-listing requests. */
const TOKEN_HEADER = 'x-orsus-auth-token'
/** Console tag of listing diagnostics; product profiles mount no console exporter for `ctx.logger`. */
const LOG_TAG = '[llm-orsus-account]'

/** Connection facts of one account operation: protocol settings plus the catalog resolved with them. */
interface AccountConnection extends ResolvedOrsusOptions {
  readonly catalog: AccountCatalog
}

function refuse(model: string, refusal: CatalogRefusal | undefined): void {
  if (refusal === undefined) return
  switch (refusal.kind) {
    case 'upgrade-required':
      throw new LlmError(
        `Orsus model "${model}" requires Orsus ${refusal.requiredVersion} or later; current version is ${APP_IDENTITY.version}`,
        'CLIENT_UPGRADE_REQUIRED',
      )
    case 'unsupported':
      throw new LlmError(`Orsus model "${model}" is not supported by Orsus; current version is ${APP_IDENTITY.version}`, 'MODEL_UNSUPPORTED')
    /* v8 ignore next 2 -- catalog resolution produces only the closed refusal union */
    default:
      assertNever(refusal, 'account catalog refusal')
  }
}

export function apply(ctx: Context, config: Config): void {
  const environment = launchEnvironmentOf(ctx)
  const settings = () => resolveAccountOptions(plainAccountOptions(config), environment)
  settings()
  const supported = resolveAdapterOptions({}).models
  const account = () => ctx.get('orsusAccount')
  const resolveAuth = async (connection: ResolvedOrsusOptions): Promise<OrsusRequestAuth> => {
    const token = await account()?.resolveToken(connection.baseURL)
    if (token === undefined) throw new LlmError('Sign in to Orsus to use the account provider. The request destination must allow account authentication.', 'ACCOUNT_SIGN_IN_REQUIRED')
    return {
      headers: { [TOKEN_HEADER]: token },
      onRequestError: async (error) => {
        if (!(error instanceof LlmError)) return error
        if (error.code === QUOTA_EXCEEDED_CODE) {
          return new LlmError(error.message, ACCOUNT_QUOTA_EXCEEDED_CODE, { ...error.failure, cause: error })
        }
        if (error.failure.status !== 401) return error
        const rejected = new LlmError(error.message, 'ACCOUNT_TOKEN_INVALID', { ...error.failure, cause: error })
        try { await account()?.rejectToken(token) }
        catch (_credentialRemovalFailed) { /* Storage failure cannot replace the inference failure. */ }
        return rejected
      },
    }
  }
  const catalog = new AccountModelCatalog({
    settings: () => settings().catalog,
    token: async url => account()?.resolveToken(url),
    load: (url, token, signal) => requestModelListing(url, { [TOKEN_HEADER]: token }, signal),
    now: () => Date.now(),
    info: (message) => { console.info(LOG_TAG, message) },
    warn: (message) => { console.warn(LOG_TAG, message) },
  })
  let loggedListing: ModelListing | undefined
  /** Resolve the catalog for one view, logging the listing's hidden entries once per listing. */
  const connectionOf = (view: CatalogView): AccountConnection => {
    const resolved = settings()
    const result = resolveAccountCatalog({
      listing: view.listing?.entries,
      supported,
      overrides: resolved.modelOverrides,
      routeMaxTokens: resolved.protocol.maxTokens,
      clientVersion: APP_IDENTITY.version,
    })
    if (view.listing !== loggedListing) {
      loggedListing = view.listing
      for (const problem of result.problems) console.warn(LOG_TAG, problem)
    }
    return { ...resolved.protocol, models: result.resolution, catalog: result }
  }
  const entry = { provider: PROVIDER, displayName: 'Orsus Account', settingsNs: ctx.fiber.entry?.options.id ?? name, settingsPath: [] }
  const directory = ctx.llm.registerConfigurableProviders([entry])
  let reportedError: string | undefined
  /** Publish override diagnostics on the provider directory. */
  const discovered = (view: CatalogView): AccountConnection => {
    const connection = connectionOf(view)
    const error = connection.catalog.overrideErrors.length === 0 ? undefined : connection.catalog.overrideErrors.join('; ')
    if (error !== reportedError) {
      reportedError = error
      directory.replace([error === undefined ? entry : { ...entry, error }])
    }
    return connection
  }
  registerOrsusProvider<AccountConnection>(ctx, PROVIDER, {
    providerName: 'Orsus Account',
    options: () => connectionOf(catalog.current()),
    connect: async signal => connectionOf(await catalog.view(signal)),
    resolveAuth,
    admit: (connection, model) => { refuse(model, connection.catalog.refusals.get(model)) },
    discoverModels: async (provider) => {
      const view = await catalog.view()
      return view.signedIn ? discovered(view).catalog.offered.map(model => catalogModelInfo(provider, model)) : []
    },
  })
  ctx.effect(() => () => { catalog.dispose() }, 'llm-orsus-account: model catalog')
}
