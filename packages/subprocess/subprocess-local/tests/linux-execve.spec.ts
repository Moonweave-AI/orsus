import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runnerEnvironment, spawnRunnerInvocation } from '../src/runner-launch.ts'
import { cleanupLinuxLaunchFiles, createLinuxLaunchFiles } from '../src/runner-protocol.ts'

afterEach(() => {
  vi.doUnmock('@moonweaveai/orsus-lazy-require')
  vi.resetModules()
})

describe.skipIf(process.platform !== 'linux')('Linux libc execve binding', () => {
  it('lets a target print more than the pipe holds while the reader is slow', async () => {
    const bytes = 4_000_000
    const files = createLinuxLaunchFiles({ cwd: '/', env: { PATH: '/usr/bin:/bin' } })
    try {
      const invocation = spawnRunnerInvocation()
      const child = spawn(invocation[0], [...invocation.slice(1), '--', '/bin/sh', '-c', `head -c ${bytes} /dev/zero`], {
        env: runnerEnvironment(files.requestPath, invocation), stdio: ['ignore', 'pipe', 'pipe'],
      })
      let received = 0
      let errors = ''
      child.stdout.on('data', (chunk: Buffer) => {
        received += chunk.length
        child.stdout.pause()
        setTimeout(() => { child.stdout.resume() }, 1)
      })
      child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString() })
      const code = await new Promise((resolve) => { child.on('close', resolve) })
      expect({ code, received, errors }).toEqual({ code: 0, received: bytes, errors: '' })
    } finally {
      cleanupLinuxLaunchFiles(files)
    }
  }, 60_000)

  it.each([undefined, 'pipe'] as const)('preserves inherited stdio with control %s and reports execve errno', async (control) => {
    const nativeExecve = vi.fn(() => -1)
    const nativeFcntl = vi.fn((fd: number, command: number) => {
      if (command === 2 || command === 4) return 0
      if (command === 3) return [0, 0o4001, 0o4002][fd]
      return fd === 7 ? 1 : [1, 0, 5][fd]
    })
    const func = vi.fn((declaration: string) => declaration.includes('execve')
      ? nativeExecve
      : nativeFcntl)
    const load = vi.fn(() => ({ func }))
    const errno = vi.fn(() => 2)
    vi.doMock('@moonweaveai/orsus-lazy-require', () => ({
      createLazyRequire: () => () => ({ errno, load }),
    }))

    const { loadLinuxExecve } = await import('../src/linux-execve.ts')
    const execve = loadLinuxExecve()
    expect(loadLinuxExecve()).toBe(execve)
    expect(load).toHaveBeenCalledExactlyOnceWith(null)
    expect(func.mock.calls).toEqual([
      ['int execve(const char *pathname, const char **argv, const char **envp)'],
      ['int fcntl(int fd, int cmd, int arg)'],
    ])

    let failure: unknown
    try {
      execve('/missing/tool', ['tool', 'literal arg'], { A: '1', EMPTY: '' }, control)
    } catch (error) {
      failure = error
    }
    expect(nativeFcntl.mock.calls).toEqual([
      [0, 1, 0],
      [0, 2, 0],
      [1, 1, 0],
      [2, 1, 0],
      [2, 2, 4],
      ...control === 'pipe' ? [[7, 1, 0], [7, 2, 0]] : [],
      [0, 3, 0],
      [1, 3, 0],
      [1, 4, 1],
      [2, 3, 0],
      [2, 4, 2],
    ])
    expect(nativeExecve).toHaveBeenCalledExactlyOnceWith(
      '/missing/tool',
      ['tool', 'literal arg', null],
      ['A=1', 'EMPTY=', null],
    )
    expect(errno).toHaveBeenCalledOnce()
    expect(failure).toMatchObject({
      code: 'ENOENT',
      errno: -2,
      syscall: 'execve',
      path: '/missing/tool',
    })
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toContain("ENOENT: no such file or directory, execve '/missing/tool'")
  })

  it('reports failure to read descriptor flags before replacing the process', async () => {
    const nativeExecve = vi.fn()
    const nativeFcntl = vi.fn(() => -1)
    const func = vi.fn((declaration: string) => declaration.includes('execve')
      ? nativeExecve
      : nativeFcntl)
    const errno = vi.fn(() => 9)
    vi.doMock('@moonweaveai/orsus-lazy-require', () => ({
      createLazyRequire: () => () => ({ errno, load: () => ({ func }) }),
    }))

    const { loadLinuxExecve } = await import('../src/linux-execve.ts')
    expect(() => loadLinuxExecve()('/bin/tool', ['tool'], {})).toThrow(expect.objectContaining({
      code: 'EBADF',
      errno: -9,
      syscall: 'fcntl',
    }))
    expect(nativeFcntl).toHaveBeenCalledExactlyOnceWith(0, 1, 0)
    expect(nativeExecve).not.toHaveBeenCalled()
    expect(errno).toHaveBeenCalledOnce()
  })

  it('reports failure to clear close-on-exec before replacing the process', async () => {
    const nativeExecve = vi.fn()
    const nativeFcntl = vi.fn()
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(-1)
    const func = vi.fn((declaration: string) => declaration.includes('execve')
      ? nativeExecve
      : nativeFcntl)
    const errno = vi.fn(() => 5)
    vi.doMock('@moonweaveai/orsus-lazy-require', () => ({
      createLazyRequire: () => () => ({ errno, load: () => ({ func }) }),
    }))

    const { loadLinuxExecve } = await import('../src/linux-execve.ts')
    expect(() => loadLinuxExecve()('/bin/tool', ['tool'], {})).toThrow(expect.objectContaining({
      code: 'EIO',
      errno: -5,
      syscall: 'fcntl',
    }))
    expect(nativeFcntl.mock.calls).toEqual([
      [0, 1, 0],
      [0, 2, 0],
    ])
    expect(nativeExecve).not.toHaveBeenCalled()
    expect(errno).toHaveBeenCalledOnce()
  })
})
