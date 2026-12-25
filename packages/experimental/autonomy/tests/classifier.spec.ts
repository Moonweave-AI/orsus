import { describe, expect, it } from 'vitest'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import {
  ActionClassifier, DEFAULT_MERGE_DEPLOY_PATTERNS, isInternetToolCall, isRiskyShellCommand, isWithinRoots,
  type ActionClassification, type ResidentId,
} from '../src/index.ts'

const roots = ['/work/tree']
const classifier = () => new ActionClassifier(DEFAULT_MERGE_DEPLOY_PATTERNS)
const classOf = (c: ActionClassifier, toolName: string, input: unknown = {}, writeRoots = roots): ActionClassification =>
  c.classify({ toolName, input, writeRoots, residentId: 'ada' as ResidentId })

describe('isWithinRoots', () => {
  it('accepts the root, children, and relative paths, and rejects escapes', () => {
    expect(isWithinRoots(roots, '/work/tree')).toBe(true)
    expect(isWithinRoots(roots, '/work/tree/a/b.ts')).toBe(true)
    expect(isWithinRoots(roots, 'a/b.ts')).toBe(true)
    expect(isWithinRoots(roots, '..cache/a.ts')).toBe(true)
    expect(isWithinRoots(roots, '../other')).toBe(false)
    expect(isWithinRoots(roots, 'a/../../x')).toBe(false)
    expect(isWithinRoots(roots, '/work/treehouse/x')).toBe(false)
    expect(isWithinRoots(roots, '/etc/passwd')).toBe(false)
  })

  it('accepts any of several roots and none when there are no roots', () => {
    expect(isWithinRoots(['/a', '/b'], '/b/x')).toBe(true)
    expect(isWithinRoots([], '/a')).toBe(false)
  })
})

describe('built-in classification', () => {
  it('maps observation tools to read and todo_write to task', () => {
    const c = classifier()
    for (const tool of ['read', 'read_image', 'grep', 'glob', 'web_search', 'web_fetch']) {
      expect(classOf(c, tool)).toEqual({ kind: 'class', actionClass: 'read' })
    }
    expect(classOf(c, 'todo_write')).toEqual({ kind: 'class', actionClass: 'task' })
  })

  it('classifies asking the user as a read, so it needs no approval', () => {
    expect(classOf(classifier(), 'ask_user_question')).toEqual({ kind: 'class', actionClass: 'read' })
  })

  it('maps writes inside the roots to write-domain and outside to a scope violation', () => {
    const c = classifier()
    expect(classOf(c, 'write', { file_path: 'a.txt' })).toEqual({ kind: 'class', actionClass: 'write-domain' })
    expect(classOf(c, 'edit', { file_path: '/work/tree/a.txt' })).toEqual({ kind: 'class', actionClass: 'write-domain' })
    expect(classOf(c, 'write', { file_path: '/etc/hosts' })).toMatchObject({ kind: 'scope-violation', reason: expect.stringContaining('/etc/hosts') as string })
    expect(classOf(c, 'write', { file_path: '/etc/hosts' }, [])).toMatchObject({ reason: expect.stringContaining('no writable directory') as string })
  })

  it('treats a workspace look as a routine read', () => {
    expect(classOf(classifier(), 'look', { target: 'chart.png' })).toEqual({ kind: 'class', actionClass: 'read' })
  })

  it('treats a write without a readable path as a scope violation', () => {
    const c = classifier()
    expect(classOf(c, 'write', {})).toMatchObject({ kind: 'scope-violation' })
    expect(classOf(c, 'write', null)).toMatchObject({ kind: 'scope-violation' })
    expect(classOf(c, 'write', { file_path: 3 })).toMatchObject({ kind: 'scope-violation' })
  })

  it('classifies str_replace_editor by command', () => {
    const c = classifier()
    expect(classOf(c, 'str_replace_editor', { command: 'view', path: '/etc/hosts' })).toEqual({ kind: 'class', actionClass: 'read' })
    expect(classOf(c, 'str_replace_editor', { command: 'create', path: '/work/tree/x' })).toEqual({ kind: 'class', actionClass: 'write-domain' })
    expect(classOf(c, 'str_replace_editor', { command: 'create', path: '/x' })).toMatchObject({ kind: 'scope-violation' })
    expect(classOf(c, 'str_replace_editor', {})).toMatchObject({ kind: 'scope-violation' })
  })

  it('classifies shell commands: merge/deploy patterns, worktree commands, foreign directories', () => {
    const c = classifier()
    for (const command of ['git push origin main', 'git -C x merge feature', 'GIT PUSH', 'pnpm publish', 'kubectl apply -f x', 'ls && ./deploy.sh', 'gh pr merge 4']) {
      expect(classOf(c, 'bash', { command })).toEqual({ kind: 'class', actionClass: 'merge-deploy' })
    }
    expect(classOf(c, 'pwsh', { command: 'ls' })).toEqual({ kind: 'class', actionClass: 'write-domain' })
    expect(classOf(c, 'bash', { command: 'ls', workdir: 'sub' })).toEqual({ kind: 'class', actionClass: 'write-domain' })
    expect(classOf(c, 'bash', { command: 'ls', workdir: '/' })).toMatchObject({ kind: 'scope-violation' })
    expect(classOf(c, 'bash', { command: 'git push', workdir: '/' })).toMatchObject({ kind: 'scope-violation' })
    expect(classOf(c, 'bash', { command: 'ls' }, [])).toMatchObject({ kind: 'scope-violation' })
    expect(classOf(c, 'bash', {})).toEqual({ kind: 'class', actionClass: 'write-domain' })
  })

  it('gives undeclared tools external-send and marks it as the default, never a declaration', () => {
    expect(classOf(classifier(), 'mcp_unknown')).toEqual({ kind: 'class', actionClass: 'external-send', fallback: true })
  })
})

describe('declarations and dynamic classifiers', () => {
  it('does not mark an explicit external-send declaration or classifier answer as the default', () => {
    const c = classifier()
    c.declare('mail', 'external-send')
    expect(classOf(c, 'mail')).toEqual({ kind: 'class', actionClass: 'external-send' })
    c.register(call => (call.toolName === 'post' ? { kind: 'class', actionClass: 'external-send' } : undefined))
    expect(classOf(c, 'post')).toEqual({ kind: 'class', actionClass: 'external-send' })
  })

  it('lets a declaration set the class and its disposer remove only that declaration', () => {
    const c = classifier()
    const first = c.declare('custom', 'spend')
    expect(classOf(c, 'custom')).toEqual({ kind: 'class', actionClass: 'spend' })
    const second = c.declare('custom', 'task')
    first()
    expect(classOf(c, 'custom')).toEqual({ kind: 'class', actionClass: 'task' })
    second()
    expect(classOf(c, 'custom')).toEqual({ kind: 'class', actionClass: 'external-send', fallback: true })
  })

  it('preserves a replacement declaration of the same class when the earlier one is disposed', () => {
    const c = classifier()
    const first = c.declare('custom', 'spend')
    const replacement = c.declare('custom', 'spend')
    first()
    expect(classOf(c, 'custom')).toEqual({ kind: 'class', actionClass: 'spend' })
    replacement()
    expect(classOf(c, 'custom')).toEqual({ kind: 'class', actionClass: 'external-send', fallback: true })
  })

  it('disposes only the selected registration of a reused classifier callback', () => {
    const c = classifier()
    const classify = () => ({ kind: 'class', actionClass: 'spend' } as const)
    const first = c.register(classify)
    c.register(() => ({ kind: 'class', actionClass: 'task' }))
    const latest = c.register(classify)
    first()
    first()
    expect(classOf(c, 'custom')).toEqual({ kind: 'class', actionClass: 'spend' })
    latest()
    expect(classOf(c, 'custom')).toEqual({ kind: 'class', actionClass: 'task' })
  })

  it('keeps built-in scope violations when a declaration or classifier sets a different class', () => {
    const c = classifier()
    c.declare('write', 'read')
    expect(classOf(c, 'write', { file_path: '/etc/hosts' })).toMatchObject({ kind: 'scope-violation' })
    c.register(() => ({ kind: 'class', actionClass: 'read' }))
    expect(classOf(c, 'bash', { command: 'ls', workdir: '/' })).toMatchObject({ kind: 'scope-violation' })
  })

  it('asks the latest classifier first, falls through on undefined, and stops asking after dispose', () => {
    const c = classifier()
    const disposeA = c.register(call => (call.toolName === 'x' ? { kind: 'class', actionClass: 'spend' } : undefined))
    const disposeB = c.register(call => (call.toolName === 'x' ? { kind: 'class', actionClass: 'task' } : undefined))
    expect(classOf(c, 'x')).toEqual({ kind: 'class', actionClass: 'task' })
    expect(classOf(c, 'read')).toEqual({ kind: 'class', actionClass: 'read' })
    disposeB()
    expect(classOf(c, 'x')).toEqual({ kind: 'class', actionClass: 'spend' })
    disposeA()
    disposeA()
    expect(classOf(c, 'x')).toEqual({ kind: 'class', actionClass: 'external-send', fallback: true })
  })
})

describe('isInternetToolCall', () => {
  it('flags web, live feed, scholar, external browser, network shell, and MCP/connector calls', () => {
    for (const [name, args] of [
      ['web_search', { query: 'news' }],
      ['web_fetch', { url: 'https://example.com' }],
      ['feed_search', { query: 'ai' }],
      ['feed_read', { id: '1' }],
      ['canti_feed_search', { query: 'ai' }],
      ['canti_feed_read', { id: '1' }],
      ['scholar_search', { query: 'transformers' }],
      ['browser_navigate', { url: 'https://example.com/docs' }],
      ['mcp__github__list_issues', {}],
      ['connector_drive_list', {}],
      ['bash', { command: 'curl -s https://example.com' }],
      ['bash', { command: 'wget https://example.com/file.tar.gz' }],
      ['bash', { command: 'ssh user@host ls' }],
      ['bash', { command: 'scp a.txt host:/tmp/' }],
      ['bash', { command: 'rsync -av src host:/dst' }],
      ['bash', { command: 'nc example.com 80' }],
      ['bash', { command: 'git clone https://github.com/org/repo.git' }],
      ['bash', { command: 'git fetch origin' }],
      ['bash', { command: 'git pull --rebase' }],
      ['bash', { command: 'git push origin main' }],
      ['bash', { command: 'npm install lodash' }],
      ['bash', { command: 'pnpm add vitest' }],
      ['bash', { command: 'pip install requests' }],
    ] as const) {
      expect(isInternetToolCall(name, args), `${name} ${JSON.stringify(args)}`).toBe(true)
    }

    const mcpDef: ToolDefinition = {
      name: 'custom_remote', description: 'remote', parameters: {}, mcpServer: 'slack',
      output: { schema: { type: 'string' }, render: () => [] }, execute: () => Promise.resolve('ok'),
    }
    expect(isInternetToolCall('custom_remote', {}, mcpDef)).toBe(true)
  })

  it('does not flag local workspace reads, edits, localhost browser navigation, or local shell commands', () => {
    for (const [name, args] of [
      ['read', { file_path: 'a.ts' }],
      ['write', { file_path: 'a.ts' }],
      ['edit', { file_path: 'a.ts' }],
      ['glob', { pattern: '**/*.ts' }],
      ['grep', { pattern: 'foo' }],
      ['todo_write', {}],
      ['browser_navigate', { url: 'http://localhost:3000' }],
      ['browser_navigate', { url: 'http://127.0.0.1:8080/app' }],
      ['browser_navigate', { url: 'about:blank' }],
      ['bash', { command: 'git status' }],
      ['bash', { command: 'git diff HEAD' }],
      ['bash', { command: 'git commit -m "fix"' }],
      ['bash', { command: 'pnpm test' }],
      ['bash', { command: 'ls -la' }],
    ] as const) {
      expect(isInternetToolCall(name, args), `${name} ${JSON.stringify(args)}`).toBe(false)
    }
  })
})

describe('isRiskyShellCommand', () => {
  it('flags destructive, push/merge/publish, infra, docker prune, and sudo commands', () => {
    for (const command of [
      'rm -rf ./dist',
      'rm -fr /tmp/build',
      'git push origin main',
      'git reset --hard HEAD~1',
      'git clean -fd',
      'gh pr merge 42',
      'npm publish',
      'pnpm publish --access public',
      'kubectl apply -f deploy.yaml',
      'kubectl delete pod web-1',
      'terraform apply -auto-approve',
      'terraform destroy',
      'docker rm my-container',
      'docker system prune -af',
      'sudo apt update',
    ]) {
      expect(isRiskyShellCommand(command), command).toBe(true)
    }
  })

  it('allows routine local build, test, inspection, and local git commands', () => {
    for (const command of [
      undefined,
      '',
      'ls -la',
      'git status',
      'git diff',
      'git commit -m "feat: add tests"',
      'pnpm run test',
      'npx vitest run',
      'rm single-temp-file.txt',
      'mkdir -p build/out',
    ]) {
      expect(isRiskyShellCommand(command), String(command)).toBe(false)
    }
  })
})
