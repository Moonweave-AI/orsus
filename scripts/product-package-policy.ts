/** Non-default package roles retained outside the experimental group. */

/** Product role that does not require a default runtime mount. */
export type ProductPackageCategory = 'optional' | 'sdk' | 'build' | 'test' | 'web-distribution' | 'declarations'

/** One explicitly maintained package role and its reason. */
export interface ProductPackagePolicy {
  /** Why this package remains outside the experimental group. */
  readonly reason: string
  /** The supported product role checked against its directory. */
  readonly category: ProductPackageCategory
}

/**
 * Exceptions to default runtime reachability, keyed by repository-relative package directory.
 * Optional integrations may be reached by an optional bundle without becoming default capabilities.
 */
export const PRODUCT_PACKAGE_POLICY: Readonly<Record<string, ProductPackagePolicy>> = {
  'packages/client/ui-jobs': { category: 'optional', reason: 'Standalone jobs view replaced in the default Web composition by the Session summary and retained for custom Web profiles.' },
  'packages/client/ui-permission-presets': { category: 'optional', reason: 'Standalone permission selector replaced in the default Web composition by the session workbench and retained for custom Web profiles.' },
  'packages/client/ui-schedule': { category: 'optional', reason: 'Standalone schedule page replaced in the default Web composition by client-ui-customize and retained for custom Web profiles.' },
  'packages/client/ui-sidebar-files': { category: 'optional', reason: 'Standalone sidebar file tree replaced in the default Web composition by client-ui-files and retained for custom Web profiles.' },
  'packages/lsp/lsp': { category: 'optional', reason: 'Service definition for deployment-configured language servers.' },
  'packages/lsp/lsp-stdio': { category: 'optional', reason: 'Requires an explicit server list and language-server executables.' },
  'packages/lsp/tool-lsp': { category: 'optional', reason: 'Model tools selected together with a configured LSP provider.' },
  'packages/ssh/ssh-helper-runtime': { category: 'optional', reason: 'Private executable carrier for explicitly configured SSH connections.' },
  'packages/ssh/fs-remote-helper': { category: 'optional', reason: 'Remote filesystem provider selected over a named remote-helper connection.' },
  'packages/ssh/sandbox-remote-helper': { category: 'optional', reason: 'Remote confinement provider selected over a named remote-helper connection.' },
  'packages/subagent/subagent-claude-code': { category: 'optional', reason: 'Separately installed native Claude Code agent integration.' },
  'packages/subagent/subagent-codex': { category: 'optional', reason: 'Separately installed native Codex agent integration.' },
  'packages/subagent/subagent-orsus-sdk': { category: 'optional', reason: 'Requires an explicitly configured external Orsus home.' },
  'packages/web/web-search-orsus': { category: 'optional', reason: 'Orsus Messages search provider; the shipped default is SearXNG.' },
  'packages/web/web-search-exa': { category: 'optional', reason: 'Alternative search provider requiring its own API credentials.' },
  'packages/web/web-search-perplexity': { category: 'optional', reason: 'Alternative search provider requiring its own API credentials.' },
  'packages/compaction/tool-recall': { category: 'optional', reason: 'Model tool mounted next to a compaction backend by deployments that want recall; the shipped base keeps its request schema unchanged.' },
  'packages/context/harness-dev-context': { category: 'optional', reason: 'Repository contributor context disabled in the default Web composition and enabled explicitly when developing Orsus.' },
  'packages/context/tmux-context': { category: 'optional', reason: 'Context contribution requiring a tmux pane.' },
  'packages/fs/tool-str-replace-editor': { category: 'optional', reason: 'Explicit alternative to the default filesystem editing tools.' },
  'packages/llm/llm-orsus-account': { category: 'optional', reason: 'Orsus account inference provider; base disables it because account login supplies product identity and inference requires a configured provider.' },
  'packages/sdk/client': { category: 'sdk', reason: 'Published TypeScript embedding client runs in the consumer process.' },
  'packages/typert/generator': { category: 'build', reason: 'Build-time generation of type metadata.' },
  'packages/test-support/agent-loop-testkit': { category: 'test', reason: 'Published agent-loop test harness.' },
  'packages/test-support/client-runtime': { category: 'test', reason: 'Published browser plugin test harness.' },
  'packages/test-support/llm-mock-server': { category: 'test', reason: 'Published model-provider test server.' },
  'packages/test-support/llm-replay': { category: 'test', reason: 'Published recorded-model replay harness.' },
  'packages/test-support/loader-smoke': { category: 'test', reason: 'Published plugin Loader smoke-test harness.' },
  'packages/test-support/remote-mock': { category: 'test', reason: 'Published typed Remote test proxies.' },
  'packages/test-support/session-snapshot': { category: 'test', reason: 'Published Session snapshot replay harness.' },
  'packages/client/web': { category: 'web-distribution', reason: 'Browser boot kernel bundled into the Web distribution.' },
  'packages/client/ui-dockkit': { category: 'web-distribution', reason: 'Layout library bundled into the Web distribution.' },
}
