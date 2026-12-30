/**
 * The command-line agents Orsus knows how to find, sign in to, update, and drive. Flags and protocols follow
 * each vendor's public documentation and the Agent Client Protocol registry; version-dependent flags are probed
 * against `--help` before use.
 *
 * @module @moonweaveai/orsus-subagent/harness-catalog
 */

import type { HarnessFamily, HarnessProtocol } from './harness-types.ts'

/** One catalogued command-line agent. */
export interface HarnessCatalogEntry {
  readonly id: string
  readonly family: HarnessFamily
  readonly displayName: string
  readonly protocol: HarnessProtocol
  /** Executable names, tried in order. */
  readonly binaries: readonly string[]
  /** Default arguments that start the protocol mode before `--help` adaptation. */
  readonly args: readonly string[]
  /** Optional arguments used to inspect `--help` when protocol flags vary across versions. */
  readonly helpProbeArgs?: readonly string[] | undefined
  /** For one-shot CLIs: the arguments that precede the prompt, which is passed as the next argument. */
  readonly promptArgs?: readonly string[] | undefined
  /** For one-shot CLIs with a documented mode that only reads: the arguments that select it. */
  readonly readOnlyArgs?: readonly string[] | undefined
  /** Arguments the reading mode adds outside a Git repository, so that the CLI does not create one. */
  readonly noRepositoryArgs?: readonly string[] | undefined
  /** Flag naming the model, when the one-shot mode accepts one. */
  readonly modelFlag?: string | undefined
  /** Folders under the home directory where the vendor's installer puts the executable. */
  readonly homeDirs?: readonly string[] | undefined
  /** Command that signs the person in. */
  readonly signInCommand: string
  /** Command the CLI answers with its sign-in state, when it has one. */
  readonly authCheckArgs?: readonly string[] | undefined
  /** Variables that sign the CLI in; only those that reach it count, so none names a credential. */
  readonly authEnvVars?: readonly string[] | undefined
  /** Command the vendor documents to update the CLI. */
  readonly updateCommand?: string | undefined
  readonly docsUrl: string
}

/** Every built-in CLI agent in display order. */
export const HARNESS_CATALOG: readonly HarnessCatalogEntry[] = [
  {
    id: 'claude-code', family: 'claude-code', displayName: 'Claude Code', protocol: 'claude-sdk',
    binaries: ['claude'], args: [], homeDirs: ['.claude/local'], signInCommand: 'claude auth login',
    authCheckArgs: ['auth', 'status'],
    authEnvVars: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'],
    updateCommand: 'claude update',
    docsUrl: 'https://code.claude.com/docs/en/cli-reference',
  },
  {
    id: 'codex', family: 'codex', displayName: 'Codex', protocol: 'codex-app-server',
    binaries: ['codex'], args: ['app-server'], helpProbeArgs: ['app-server', '--help'],
    signInCommand: 'codex login', authCheckArgs: ['login', 'status'],
    authEnvVars: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
    updateCommand: 'npm install -g @openai/codex@latest',
    docsUrl: 'https://developers.openai.com/codex/cli',
  },
  {
    id: 'gemini-cli', family: 'gemini-cli', displayName: 'Gemini CLI', protocol: 'acp',
    binaries: ['gemini'], args: ['--acp'], helpProbeArgs: ['--help'],
    signInCommand: 'gemini',
    authEnvVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'],
    updateCommand: 'npm install -g @google/gemini-cli@latest',
    docsUrl: 'https://github.com/google-gemini/gemini-cli',
  },
  {
    id: 'antigravity', family: 'antigravity', displayName: 'Antigravity', protocol: 'acp',
    binaries: ['agy'], args: ['acp'],
    signInCommand: 'agy login',
    updateCommand: 'agy update',
    docsUrl: 'https://antigravity.google/docs',
  },
  {
    id: 'opencode', family: 'opencode', displayName: 'OpenCode', protocol: 'acp',
    binaries: ['opencode'], args: ['acp'], homeDirs: ['.opencode/bin'], signInCommand: 'opencode auth login',
    updateCommand: 'opencode upgrade',
    docsUrl: 'https://opencode.ai/docs',
  },
  {
    id: 'cursor', family: 'cursor', displayName: 'Cursor', protocol: 'acp',
    binaries: ['cursor-agent'], args: ['acp'], signInCommand: 'cursor-agent login',
    authCheckArgs: ['status'],
    updateCommand: 'cursor-agent update',
    docsUrl: 'https://cursor.com/docs/cli/overview',
  },
  {
    id: 'grok', family: 'grok', displayName: 'Grok', protocol: 'acp',
    binaries: ['grok'], args: ['agent', 'stdio'], homeDirs: ['.grok/bin'], signInCommand: 'grok login',
    updateCommand: 'grok update',
    docsUrl: 'https://docs.x.ai/build',
  },
  {
    id: 'copilot', family: 'copilot', displayName: 'GitHub Copilot', protocol: 'acp',
    binaries: ['copilot'], args: ['--acp'], helpProbeArgs: ['--help'],
    signInCommand: 'copilot login',
    updateCommand: 'npm install -g @github/copilot@latest',
    docsUrl: 'https://docs.github.com/en/copilot/concepts/agents/about-copilot-cli',
  },
  {
    id: 'qwen', family: 'qwen', displayName: 'Qwen Code', protocol: 'acp',
    binaries: ['qwen'], args: ['--acp'], helpProbeArgs: ['--help'],
    signInCommand: 'qwen',
    updateCommand: 'npm install -g @qwen-code/qwen-code@latest',
    docsUrl: 'https://github.com/QwenLM/qwen-code',
  },
  {
    id: 'kimi', family: 'kimi', displayName: 'Kimi', protocol: 'acp',
    binaries: ['kimi'], args: ['acp'], signInCommand: 'kimi login',
    updateCommand: 'kimi upgrade',
    docsUrl: 'https://moonshotai.github.io/kimi-code/en/guides/getting-started.html',
  },
  {
    id: 'goose', family: 'goose', displayName: 'Goose', protocol: 'acp',
    binaries: ['goose'], args: ['acp'], signInCommand: 'goose configure',
    updateCommand: 'goose update',
    docsUrl: 'https://block.github.io/goose/docs',
  },
  {
    id: 'amp', family: 'amp', displayName: 'Amp', protocol: 'stream-json',
    binaries: ['amp'], args: [], promptArgs: ['--stream-json', '-x'], homeDirs: ['.amp/bin'], signInCommand: 'amp login',
    updateCommand: 'amp update',
    docsUrl: 'https://ampcode.com/docs/cli',
  },
  {
    id: 'cline', family: 'cline', displayName: 'Cline', protocol: 'acp',
    binaries: ['cline'], args: ['--acp'], signInCommand: 'cline auth',
    updateCommand: 'npm install -g cline@latest',
    docsUrl: 'https://docs.cline.bot',
  },
  {
    id: 'auggie', family: 'auggie', displayName: 'Auggie', protocol: 'acp',
    binaries: ['auggie'], args: ['--acp'], signInCommand: 'auggie login',
    authEnvVars: ['AUGMENT_SESSION_AUTH'],
    updateCommand: 'npm install -g @augmentcode/auggie@latest',
    docsUrl: 'https://docs.augmentcode.com/cli',
  },
  {
    id: 'crush', family: 'crush', displayName: 'Crush', protocol: 'cli',
    binaries: ['crush'], args: [], promptArgs: ['run'], signInCommand: 'crush login',
    updateCommand: 'npm install -g @charmland/crush@latest',
    docsUrl: 'https://github.com/charmbracelet/crush',
  },
  {
    id: 'droid', family: 'droid', displayName: 'Droid', protocol: 'acp',
    binaries: ['droid'], args: ['exec', '--output-format', 'acp-daemon'],
    signInCommand: 'droid',
    updateCommand: 'npm install -g droid@latest',
    docsUrl: 'https://docs.factory.ai',
  },
  {
    id: 'pi', family: 'pi', displayName: 'Pi', protocol: 'cli',
    binaries: ['pi'], args: [], promptArgs: ['-p'], readOnlyArgs: ['--tools', 'read,grep,find,ls'], modelFlag: '--model',
    signInCommand: 'pi',
    updateCommand: 'npm install -g @earendil-works/pi-coding-agent@latest',
    docsUrl: 'https://docs.earendil.com/pi/latest/usage',
  },
  {
    id: 'aider', family: 'aider', displayName: 'Aider', protocol: 'cli',
    binaries: ['aider'], args: ['--yes-always', '--no-auto-commits', '--no-stream'], helpProbeArgs: ['--help'],
    promptArgs: ['--message'],
    readOnlyArgs: ['--chat-mode', 'ask', '--dry-run', '--no-gitignore', '--no-suggest-shell-commands'],
    noRepositoryArgs: ['--no-git'], modelFlag: '--model', signInCommand: 'aider',
    updateCommand: 'aider --upgrade',
    docsUrl: 'https://aider.chat/docs/scripting.html',
  },
]
