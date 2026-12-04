import { afterEach, describe, expect, it } from 'vitest'
import { unwrapTexLog } from '../src/index.ts'
import { bootVerify, callOptions, rejectedCode, type BootedVerify } from './support/harness.ts'

let booted: BootedVerify | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const CLEAN_LOG = [
  'This is pdfTeX, Version 3.141592653 (TeX Live 2025)',
  '(./main.tex',
  'LaTeX2e <2024-11-01>',
  '(/usr/share/texlive/texmf-dist/tex/latex/base/article.cls',
  'Document Class: article 2024/06/29 v1.4n Standard LaTeX document class',
  ')',
  '(./neurips_2025.sty)',
  'Overfull \\hbox (2.5pt too wide) in paragraph at lines 10--12',
  ')',
  'Output written on main.pdf (9 pages, 123456 bytes).',
  '',
].join('\n')

async function verifyLog(artifact: Record<string, unknown>, config = {}): Promise<{ status: string; codes: string[]; messages: string[] }> {
  booted = await bootVerify({ config })
  const result = await booted.verifiers.verifyDetailed('latex-compile-log', artifact, callOptions())
  await booted.dispose()
  booted = undefined
  const { findings, status } = result
  return { status, codes: findings.map(finding => finding.code), messages: findings.map(finding => finding.message) }
}

const inline = (text: string): Record<string, unknown> => ({ log: { text, label: 'main.log' } })

describe('latex-compile-log verifier', () => {
  it('accepts a clean build within its page limit and style requirements', async () => {
    const result = await verifyLog({ ...inline(CLEAN_LOG), minPages: 8, maxPages: 9, requiredStyleFiles: ['neurips_2025.sty'] })
    expect(result).toEqual({ status: 'supported', codes: [], messages: [] })
  })

  it('reports undefined references and citations with their pages and lines', async () => {
    const log = [
      "LaTeX Warning: Reference `fig:missing' on page 3 undefined on input line 41.",
      "LaTeX Warning: Citation `smith2020' on page 1 undefined on input line 12.",
      "Package natbib Warning: Citation `jones2021' on page 2 undefined on input line 30.",
      'Output written on main.pdf (3 pages, 1 bytes).',
    ].join('\n')
    const result = await verifyLog(inline(log))
    expect(result.status).toBe('contradicted')
    expect(result.codes).toEqual(['UNDEFINED_REFERENCE', 'UNDEFINED_CITATION', 'UNDEFINED_CITATION'])
    expect(result.messages[0]).toBe('reference "fig:missing" is undefined (page 3, input line 41)')
  })

  it('reports missing glyphs', async () => {
    const result = await verifyLog(inline([
      'Missing character: There is no ^^e4 (U+00E4) in font cmr10!',
      'Output written on main.pdf (1 page, 1 bytes).',
    ].join('\n')))
    expect(result.codes).toEqual(['MISSING_GLYPH'])
    expect(result.messages[0]).toBe('no glyph for ^^e4 (U+00E4) in font cmr10')
  })

  it('reports overfull boxes only above the configured bound; a call may tighten it but not loosen it', async () => {
    const log = ['Overfull \\hbox (4.9pt too wide) in paragraph at lines 5--6', 'Overfull \\hbox (30.1pt too wide) in paragraph at lines 20--21', 'Overfull \\vbox (12.0pt too high) has occurred while \\output is active', 'Output written on main.pdf (1 page, 1 bytes).'].join('\n')
    const defaults = await verifyLog(inline(log))
    expect(defaults.messages).toEqual([
      'an overfull hbox of 30.1pt exceeds the 5pt bound at input line 20',
      'an overfull vbox of 12.0pt exceeds the 5pt bound',
    ])
    const tightened = await verifyLog({ ...inline(log), overfullBoundPt: 1 })
    expect(tightened.codes).toHaveLength(3)
    const looser = await verifyLog({ ...inline(log), overfullBoundPt: 500 })
    expect(looser.codes).toHaveLength(2) // a call cannot loosen the configured bound
    const configured = await verifyLog(inline(log), { overfullBoundPt: 20 })
    expect(configured.codes).toEqual(['OVERFULL_BOX'])
  })

  it('reports TeX errors, a missing style file, and a build that wrote no output', async () => {
    const log = ['! Undefined control sequence.', "! LaTeX Error: File `neurips_2025.sty' not found.", '! Emergency stop at /home/me/paper/main.tex line 3.', 'No pages of output.'].join('\n')
    const result = await verifyLog(inline(log))
    expect(result.codes).toEqual(['TEX_ERROR', 'STYLE_FILE_MISSING', 'TEX_ERROR', 'NO_OUTPUT'])
    expect(result.messages[1]).toBe('style file neurips_2025.sty was not found')
    expect(result.messages[2]).not.toContain('/home/me')
  })

  it('checks the page count and the loaded style files', async () => {
    const tooMany = await verifyLog({ ...inline(CLEAN_LOG), maxPages: 8 })
    expect(tooMany.codes).toEqual(['TOO_MANY_PAGES'])
    const tooFew = await verifyLog({ ...inline(CLEAN_LOG), minPages: 10 })
    expect(tooFew.codes).toEqual(['TOO_FEW_PAGES'])
    const style = await verifyLog({ ...inline(CLEAN_LOG), requiredStyleFiles: ['icml2025.sty', 'article.cls'] })
    expect(style.messages).toEqual(['style file icml2025.sty was not loaded'])
  })

  it('joins file names that TeX wrapped at 79 characters when it looks for loaded style files', async () => {
    const deep = `(${'/dir'.repeat(20)}/neurips_2025.sty`
    const wrapped = `${deep.slice(0, 79)}\n${deep.slice(79)}\nOutput written on main.pdf (1 page, 1 bytes).`
    expect(deep.length).toBeGreaterThan(79)
    const result = await verifyLog({ ...inline(wrapped), requiredStyleFiles: ['neurips_2025.sty'] })
    expect(result.codes).toEqual([])
  })

  it('numbers the physical line where a wrapped line starts', () => {
    const long = 'x'.repeat(79)
    expect(unwrapTexLog(`first\n${long}\ntail\nlast`).map(line => line.line)).toEqual([1, 2, 4])
    expect(unwrapTexLog(long)).toEqual([{ line: 1, text: long }])
  })

  it('reports BibTeX problems from the .blg', async () => {
    const blg = [
      'This is BibTeX, Version 0.99d',
      'Warning--I didn\'t find a database entry for "ghost2020"',
      "I couldn't open database file /home/me/paper/missing.bib",
      'Warning--empty author in smith2019',
      'Warning--I found no \\citation commands---while reading file main.aux',
      '(There were 2 error messages)',
    ].join('\n')
    const result = await verifyLog({ ...inline(CLEAN_LOG), blg: { text: blg, label: 'main.blg' } })
    expect(result.codes).toEqual(['BIB_ENTRY_MISSING', 'BIB_FILE_MISSING', 'BIB_WARNING', 'BIB_NO_CITATIONS', 'BIB_ERRORS'])
    expect(result.messages[1]).toBe('BibTeX could not open missing.bib')
  })

  it('reads the log and the blg from files and labels the source with the log path', async () => {
    booted = await bootVerify({ files: { 'build/main.log': CLEAN_LOG, 'build/main.blg': 'This is BibTeX\n' } })
    const claimId = await booted.verifiers.verify('latex-compile-log', { log: { path: 'build/main.log' }, blg: { path: 'build/main.blg' } }, callOptions())
    const [link] = booted.ctx.evidence.linksOf(claimId)
    expect(booted.ctx.evidence.getSource(link!.sourceId)?.locator).toBe('build/main.log')
    expect(booted.files.reads).toEqual(['build/main.log', 'build/main.blg'])
  })

  it('surfaces an unreadable log as an error', async () => {
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('latex-compile-log', { log: { path: 'nope.log' } }, callOptions()))).toBe('VERIFY_FILE_UNREADABLE')
  })

  it('rejects absolute paths and unknown fields', async () => {
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('latex-compile-log', { log: { path: '/var/main.log' } }, callOptions()))).toBe('VERIFY_ARTIFACT_INVALID')
    expect(await rejectedCode(booted.verifiers.verify('latex-compile-log', { log: { path: 'a.log' }, extra: 1 }, callOptions()))).toBe('VERIFY_ARTIFACT_INVALID')
    expect(await rejectedCode(booted.verifiers.verify('latex-compile-log', { log: { path: 'a\u0001.log' } }, callOptions()))).toBe('VERIFY_ARTIFACT_INVALID')
  })
})
