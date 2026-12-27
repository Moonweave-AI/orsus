/** Which programs may be allowed lastingly: the Linux identity run by a real Python, and the shared script-host rule. */
import { spawnSync } from 'node:child_process'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { LINUX_IDENTITY_SCRIPT } from '../src/drivers/linux-driver.ts'
import { runsOtherPrograms } from '../src/script-hosts.ts'

const Identity = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), executablePath: z.string(), persistable: z.boolean() })

/** A pretend `/proc` whose processes run files of this temporary folder. */
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orsus-identity-')))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const file = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true, mode: 0o755 })
    writeFileSync(join(root, path), content, { mode: 0o755 })
    return join(root, path)
  }
  const run = (pid: number, executable: string) => {
    file(`proc/${pid}/stat`, `${pid} (a b) S ${Array.from({ length: 18 }, () => '0').join(' ')} ${pid}00 0`)
    rmSync(join(root, `proc/${pid}/exe`), { force: true })
    symlinkSync(executable, join(root, `proc/${pid}/exe`))
  }
  const identify = (pid: number, flatpakRoots: string[] = [], appMount = '/app') => {
    const code = `${LINUX_IDENTITY_SCRIPT}\nimport json, sys\nprint(json.dumps(application_identity(int(sys.argv[1]), sys.argv[2], tuple(sys.argv[4:]), sys.argv[3])))`
    const result = spawnSync('python3', ['-', String(pid), join(root, 'proc'), appMount, ...flatpakRoots], { input: code, encoding: 'utf8' })
    expect(result.stderr).toBe('')
    return Identity.parse(JSON.parse(result.stdout))
  }
  return { root, file, run, identify }
}

describe.skipIf(process.platform === 'win32')('Linux application identity', () => {
  it('stays with the same file across processes and changes with its content', () => {
    const f = fixture()
    const editor = f.file('opt/editor/editor', 'version one')
    f.run(10, editor)
    f.run(11, editor)
    const first = f.identify(10)
    expect(first).toMatchObject({ executablePath: editor, persistable: true })
    expect(f.identify(11).id).toBe(first.id)
    writeFileSync(editor, 'version two, replaced')
    expect(f.identify(11).id).not.toBe(first.id)
  })

  it('gives only a process identity to a program that others can replace or nobody can read', () => {
    const f = fixture()
    const shared = f.file('shared/tool', 'tool')
    chmodSync(dirname(shared), 0o777)
    f.run(10, shared)
    f.run(11, shared)
    expect(f.identify(10).persistable).toBe(false)
    expect(f.identify(11).id).not.toBe(f.identify(10).id)
    f.run(12, join(f.root, 'gone'))
    expect(f.identify(12).persistable).toBe(false)
  })

  it('names a Flatpak by its id only when the running file is the installed one', () => {
    const f = fixture()
    const roots = [join(f.root, 'flatpak')]
    const mount = join(f.root, 'sandbox/app')
    const installed = join(f.root, 'flatpak/org.example.Notes/x86_64/stable/abc/files')
    const real = f.file('flatpak/org.example.Notes/x86_64/stable/abc/files/bin/notes', 'notes')
    mkdirSync(join(mount, 'bin'), { recursive: true })
    // Inside a sandbox `/app/bin/notes` is the installed file; a hard link gives the pretend process that file.
    linkSync(real, join(mount, 'bin/notes'))
    const sandbox = `[Application]\nname=org.example.Notes\n[Instance]\napp-path=${installed}\n`
    f.run(20, join(mount, 'bin/notes'))
    f.file('proc/20/root/.flatpak-info', sandbox)
    const notes = f.identify(20, roots, mount)
    expect(notes.persistable).toBe(true)
    // Another program claiming the same id is not that application.
    f.run(21, f.file('sandbox/app/bin/other', 'other'))
    f.file('proc/21/root/.flatpak-info', sandbox)
    expect(f.identify(21, roots, mount).id).not.toBe(notes.id)
    // The id, not the file, is what a saved decision names: an update keeps it.
    writeFileSync(real, 'notes, updated')
    expect(f.identify(20, roots, mount).id).toBe(notes.id)
  })
})

describe('programs that run other programs', () => {
  it.each([
    'C:\\Windows\\System32\\cmd.exe', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\Windows\\System32\\wscript.exe', 'C:\\Windows\\System32\\wsl.exe',
    'C:\\Python312\\pythonw.exe', '/usr/bin/python3.12', '/usr/bin/node', '/usr/lib/electron33/electron',
    '/usr/bin/bash', '/usr/libexec/gnome-terminal-server', '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
    'C:\\Windows\\explorer.exe',
  ])('never allows %s lastingly', (path) => {
    expect(runsOtherPrograms(path)).toBe(true)
  })

  it.each([
    'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE', 'C:\\Program Files\\Obsidian\\Obsidian.exe',
    '/usr/bin/gedit', '/Applications/Fixture.app/Contents/MacOS/Fixture',
  ])('leaves %s to the person', (path) => {
    expect(runsOtherPrograms(path)).toBe(false)
  })
})
