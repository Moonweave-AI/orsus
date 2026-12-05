import { describe, expect, it } from 'vitest'
import { ActionClassifier, DEFAULT_MERGE_DEPLOY_PATTERNS, isWithinRoots, type ActionClassification, type ResidentId } from '../src/index.ts'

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
