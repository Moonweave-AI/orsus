/** Source checks for the changed-files and explicit-delivery layout. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/client/${name}`, import.meta.url)), 'utf8')

describe('deliverables layout', () => {
  it('keeps the first file-section offset and removes the second', () => {
    expect(read('ChangedFiles.module.css')).toMatch(/\.link\s*\{[^}]*margin-inline-start:\s*-6px/s)
    const deliveries = read('Deliverables.module.css')
    expect(deliveries).toMatch(/\.root\s*\{[^}]*margin-top:\s*4px/s)
    expect(deliveries).toMatch(/\.root\[data-after-changes='true'\]\s*\{\s*margin-top:\s*0;\s*\}/)
    expect(deliveries).toMatch(/\.file\s*\{[^}]*height:\s*60px;[^}]*padding:\s*8px 10px/s)
    expect(deliveries).toMatch(/\.fileIcon\s*\{[^}]*box-sizing:\s*border-box;[^}]*width:\s*40px;[^}]*height:\s*40px/s)
    expect(deliveries).not.toMatch(/\.fileIcon\s*\{[^}]*(?:border:|box-shadow:)/s)
    expect(deliveries).toMatch(/\.fileIcon\s*\{[^}]*background:\s*var\(--dsw-control-fill\)/s)
    expect(read('PresentedFileCard.tsx')).toMatch(/<FileTypeIcon path=\{file\.path\} size=\{20\} \/>/)
    expect(deliveries).toMatch(/\.fileName\s*\{[^}]*font-size:\s*var\(--dsw-font-size-13\);[^}]*line-height:\s*var\(--dsw-leading-13\)/s)
    expect(deliveries).toMatch(/\.description\s*\{[^}]*font-size:\s*var\(--dsw-font-size-12\);[^}]*line-height:\s*var\(--dsw-leading-12\)/s)
    expect(deliveries).toMatch(/\.presented\s*\{[^}]*gap:\s*10px/s)
  })

})
