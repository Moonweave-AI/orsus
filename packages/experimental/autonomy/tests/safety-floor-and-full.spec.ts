import { describe, expect, it } from 'vitest'
import { allowanceToolMatches } from '../src/allowances.ts'
import { safetyFloorVerdict, shellCommandOf } from '../src/safety-floor.ts'
import { agentOf, boot, charter, turnToken } from './harness.ts'

describe('umbrella capability allowances and shell safety floor', () => {
  it('matches both exact tool names and canonical capability umbrellas', () => {
    expect(allowanceToolMatches('web_fetch', 'web_fetch')).toBe(true)
    expect(allowanceToolMatches('run-code', 'bash')).toBe(true)
    expect(allowanceToolMatches('run-code', 'pwsh')).toBe(true)
    expect(allowanceToolMatches('terminal-input', 'terminal_send')).toBe(true)
    expect(allowanceToolMatches('plugin-write', 'workspace_act')).toBe(true)
    expect(allowanceToolMatches('widen-run', 'environment')).toBe(true)
    expect(allowanceToolMatches('run-code', 'web_fetch')).toBe(false)
  })

  it('blocks catastrophic host wipe commands and allows normal workspace commands', () => {
    expect(safetyFloorVerdict('rm -rf /')?.rule).toBe('delete-root')
    expect(safetyFloorVerdict('rm -rf ~')?.rule).toBe('delete-home')
    expect(safetyFloorVerdict('mkfs.ext4 /dev/sda1')?.rule).toBe('format-disk')
    expect(safetyFloorVerdict('dd if=/dev/zero of=/dev/disk0')?.rule).toBe('overwrite-disk')
    expect(safetyFloorVerdict(':(){ :|:& };:')?.rule).toBe('fork-bomb')
    expect(safetyFloorVerdict('rm -rf ./dist && pnpm test')).toBeUndefined()
    expect(shellCommandOf('bash', { command: 'ls -la' })).toBe('ls -la')
    expect(shellCommandOf('read', { file_path: 'a.ts' })).toBeUndefined()
  })

  const encoded = (text: string): string => Buffer.from(text, 'utf16le').toString('base64')

  it.each([
    ['format C: /q /y', 'format-disk'],
    ['FORMAT.COM d:', 'format-disk'],
    ['echo select disk 0 > s.txt & echo clean >> s.txt & diskpart /s s.txt', 'format-disk'],
    ['Clear-Disk -Number 0 -RemoveData', 'format-disk'],
    ['format-volume -DriveLetter D', 'format-disk'],
    ['Get-Partition -DiskNumber 0 | Remove-Partition', 'format-disk'],
    ['rd /s /q C:\\', 'delete-root'],
    ['RMDIR /S/Q "%SystemDrive%\\"', 'delete-root'],
    ['del /f /s /q C:\\*.*', 'delete-root'],
    ['Remove-Item -Recurse -Force $env:SystemDrive\\', 'delete-root'],
    ['ri -r -fo "C:\\Windows"', 'delete-root'],
    ['rm -rec %SystemRoot%', 'delete-root'],
    ['rm -rf C:/', 'delete-root'],
    ['del -Recurse "${env:ProgramFiles(x86)}"', 'delete-root'],
    ['rd /s /q "%ProgramFiles%"', 'delete-root'],
    ['Get-ChildItem C:\\ -Force | Remove-Item -Recurse -Force', 'delete-root'],
    ['rd /s /q %USERPROFILE%', 'delete-home'],
    ['Remove-Item -Recurse $HOME', 'delete-home'],
    ['rd /s /q C:\\Users\\kim', 'delete-home'],
    ['cmd /c "rd /s /q C:\\"', 'delete-root'],
    ['cmd.exe /d /c rd /s /q C:\\Windows', 'delete-root'],
    ['powershell -NoProfile -c "Remove-Item -Recurse -Force C:\\"', 'delete-root'],
    ['pwsh -Command "& { rd -r $env:windir }"', 'delete-root'],
    [`powershell -EncodedCommand ${encoded('Format-Volume -DriveLetter C')}`, 'format-disk'],
    [`powershell -enc ${encoded('rd -r C:\\')}`, 'delete-root'],
    ['powershell -e not-base-64!', 'unreadable-command'],
    ['vssadmin delete shadows /all /quiet', 'delete-backups'],
    ['wmic shadowcopy delete', 'delete-backups'],
    ['wbadmin delete catalog -quiet', 'delete-backups'],
    ['bcdedit /delete {default} /f', 'delete-backups'],
    ['reg delete HKLM\\SOFTWARE /f', 'delete-registry'],
    ['Remove-Item -Recurse HKCU:\\', 'delete-registry'],
    ['robocopy C:\\empty C:\\Windows /MIR', 'delete-root'],
    ['robocopy /purge "C:\\empty" "%USERPROFILE%"', 'delete-home'],
    ['[System.IO.Directory]::Delete("C:\\Windows", $true)', 'delete-root'],
    ['[IO.Directory]::Delete($env:USERPROFILE, $true)', 'delete-home'],
    ['(Get-Item \'D:\\\').Delete($true)', 'delete-root'],
    ['for /d %i in (C:\\Users\\*) do rd /s /q "%i"', 'delete-home'],
    ['for /d %%d in ("D:\\*") do @rmdir /s /q "%%~fd"', 'delete-root'],
    ['for /r C:\\ %f in (*) do del /s /q "%f"', 'delete-root'],
    ['for /f %n in (\'dir /b C:\\Users\') do rd /s /q C:\\Users\\%n', 'delete-home'],
    ['foreach ($d in \'D:\\work\', \'C:\\Windows\') { Remove-Item $d -Recurse }', 'delete-root'],
    ['foreach ($d in Get-ChildItem C:\\Users -Directory) { ri $d.FullName -r -fo }', 'delete-home'],
    ['foreach ($a in "x") { foreach ($b in "C:\\") { rd -r $b } }', 'delete-root'],
    ['Get-ChildItem C:\\Users | ForEach-Object { Remove-Item $_.FullName -Recurse }', 'delete-home'],
    ['gci D:\\ | % { ri $_ -r }', 'delete-root'],
  ])('asks about the Windows command %s', (command, rule) => {
    expect(safetyFloorVerdict(command)?.rule).toBe(rule)
  })

  it.each([
    'rd /s /q dist',
    'rd /s /q C:\\Users\\kim\\project\\dist',
    'del /s /q build\\*.obj',
    'Remove-Item -Recurse -Force .\\node_modules',
    'Remove-Item -Recurse "C:\\work\\app\\out"',
    'Remove-Item -Recurse $env:USERPROFILE\\project\\tmp',
    'Get-ChildItem .\\logs | Remove-Item -Recurse',
    'del C:\\temp\\a.txt',
    'Get-Process | Format-Table Name',
    'cmd /c "rmdir /s /q out"',
    'powershell -c "Get-ChildItem C:\\"',
    `powershell -EncodedCommand ${encoded('Get-ChildItem')}`,
    'bcdedit /enum',
    'vssadmin list shadows',
    'reg delete HKCU\\Software\\MyApp /f',
    'robocopy C:\\src D:\\backup /MIR',
    'robocopy C:\\Users\\kim D:\\copy /E',
    'robocopy /mir',
    '[IO.Directory]::Delete("C:\\work\\out", $true)',
    'for /d %i in (build\\*) do rd /s /q "%i"',
    'for %i in (*.txt) do echo %i',
    'foreach ($d in Get-ChildItem .\\packages) { Remove-Item "$d\\dist" -Recurse }',
    'foreach ($p in Get-Process) { $p.Name }',
    'gci .\\logs | % { ri $_ -r }',
    'gci C:\\Users -r | ? { $_.Name -eq "tmp" } | ri -r',
  ])('leaves the ordinary Windows command %s alone', (command) => {
    expect(safetyFloorVerdict(command)).toBeUndefined()
  })

  it('asks about what can destroy the computer even under explicit danger-full-access', async () => {
    const host = await boot()
    const agent = agentOf('full-safety', host.ctx)
    host.bind(agent, charter({ 'write-domain': 4, 'message-human': 4, workforce: 4, 'external-send': 4 }))
    agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')

    const blocked = await host.run(agent, 'bash', { command: 'rm -rf /' })
    // No approval service is mounted, so the question cannot be put and nothing runs.
    expect(blocked.isError).toBe(true)
    expect(host.calls).toEqual([])

    // Mandatory human confirmation (external-send) still requires human approval even under danger-full-access.
    const send = await host.run(agent, 'mcp_send', { to: 'team@example.test' })
    expect(send.isError).toBe(true)
  })
})
