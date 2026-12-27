/** What is kept of a helper program's output when `wsl.exe` mixes its own notices into it. */
import { spawn } from 'node:child_process'
import { expect, it } from 'vitest'
import { finished } from '../src/process-output.ts'

it('keeps standard output apart from a UTF-16LE notice on standard error', async () => {
  const notice = 'wsl: 检测到 localhost 代理配置，但未镜像到 WSL。\r\n'
  const program = `process.stderr.write(Buffer.from(${JSON.stringify(notice)}, 'utf16le')); process.stdout.write('default via 172.31.176.1 dev eth0\\n')`
  const result = await finished(spawn(process.execPath, ['-e', program], { stdio: ['ignore', 'pipe', 'pipe'] }))
  expect(result.stdout).toBe('default via 172.31.176.1 dev eth0\n')
  expect(result.output).toContain(notice)
  expect(result.output).not.toContain('\0')
})
