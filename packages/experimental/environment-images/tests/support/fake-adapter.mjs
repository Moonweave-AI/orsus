// Fake docparse engine adapter for tests: `--mode <name>` selects the behavior; `--input` and `--output` come from the server.
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const option = name => args[args.indexOf(name) + 1]
const mode = option('--mode')
const input = option('--input')
const output = option('--output')
const log = args.includes('--log') ? option('--log') : undefined
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC', 'base64')
const write = (path, content) => { mkdirSync(join(output, path, '..'), { recursive: true }); writeFileSync(join(output, path), content) }
const fail = (code, message, exit = 2) => { write('error.json', JSON.stringify({ code, message })); process.exit(exit) }

switch (mode) {
  case 'ok':
    write('document.md', `# Parsed\n\n$$E = mc^2$$\n\nInline $a^2 + b^2 = c^2$.\n\nInput: ${readFileSync(input, 'utf8')}\n`)
    write('figures/figure-0001.png', png)
    write('tables/table-0001.csv', 'a,b\n1,2\n')
    write('references.json', JSON.stringify({ references: [{ id: 'b0', title: 'T' }, { id: 'b1', title: 'U' }], citations: [{ refId: 'b0', context: 'c' }] }))
    break
  case 'minimal':
    write('document.md', 'text\n')
    break
  case 'leftover-error':
    write('document.md', 'text\n')
    write('error.json', '{}')
    break
  case 'no-text':
    fail('NO_TEXT_LAYER', 'https://user:secret@example.invalid /private/host/paper.pdf cookie=secret')
    break
  case 'bad-code':
    fail('COOKIE_SECRET', 'https://user:secret@example.invalid')
    break
  case 'no-message':
    write('error.json', JSON.stringify({ code: 'ENGINE_ODD' }))
    process.exit(2)
    break
  case 'crash':
    process.stderr.write('https://user:secret@example.invalid /private/host/paper.pdf cookie=secret\n')
    process.exit(3)
    break
  case 'unexpected-file':
    write('document.md', 'text\n')
    write('notes.txt', 'x')
    break
  case 'nested-file':
    write('document.md', 'text\n')
    write('figures/deep/figure-0001.png', png)
    break
  case 'bad-figure-extension':
    write('document.md', 'text\n')
    write('figures/figure-0001.gif', png)
    break
  case 'bad-table-name':
    write('document.md', 'text\n')
    write('tables/one.csv', 'a\n')
    break
  case 'symlink':
    write('document.md', 'text\n')
    mkdirSync(join(output, 'figures'))
    symlinkSync('/etc/hosts', join(output, 'figures/figure-0001.png'))
    break
  case 'empty-markdown':
    write('document.md', '')
    break
  case 'no-markdown':
    write('references.json', JSON.stringify({ references: [], citations: [] }))
    break
  case 'bad-references':
    write('document.md', 'text\n')
    write('references.json', '[]')
    break
  case 'many-files':
    write('document.md', 'text\n')
    for (let index = 1; index <= 6; index += 1) write(`tables/table-${String(index).padStart(4, '0')}.csv`, 'a\n')
    break
  case 'serial':
    appendFileSync(log, `start ${Date.now()}\n`)
    await new Promise(done => setTimeout(done, 150))
    write('document.md', 'text\n')
    appendFileSync(log, `end ${Date.now()}\n`)
    break
  case 'sleep':
    appendFileSync(log, 'started\n')
    await new Promise(done => setTimeout(done, 60_000))
    break
  case 'stubborn-descendant': {
    const child = spawn(process.execPath, ['-e', `
      const { writeFileSync, appendFileSync } = require('node:fs')
      const log = process.argv[1]
      process.on('SIGTERM', () => appendFileSync(log, 'term\\n'))
      writeFileSync(log, process.pid + '\\n')
      setInterval(() => {}, 1000)
    `, log], { stdio: 'ignore' })
    await new Promise(done => child.once('close', done))
    break
  }
  case 'ignore-term':
    process.on('SIGTERM', () => {})
    appendFileSync(log, 'started\n')
    await new Promise(done => setTimeout(done, 60_000))
    break
  default:
    fail('ENGINE_FAILED', `unknown mode ${mode}`)
}
