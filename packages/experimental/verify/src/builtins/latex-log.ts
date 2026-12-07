/**
 * `latex-compile-log` verifier: reads a TeX `.log` and an optional BibTeX `.blg` and reports undefined references and
 * citations, missing glyphs, overfull boxes above a bound, errors, page count, and loaded style files.
 * @module @moonweaveai/cantilune-experimental-verify/builtins/latex-log
 */

import { z } from 'zod'
import type { Verdict, Verifier } from '../types.ts'
import { FindingCollector, clip, deterministicVerdict, group, loadText, scrubPaths, textInput } from './common.ts'

/** Artifact of the `latex-compile-log` verifier. */
export const latexLogSchema = z.object({
  /** TeX transcript (`.log`). */
  log: textInput,
  /** BibTeX transcript (`.blg`). */
  blg: textInput.optional(),
  /** Fewest pages the document must have. */
  minPages: z.number().int().positive().optional(),
  /** Most pages the document may have, such as a venue limit. */
  maxPages: z.number().int().positive().optional(),
  /** Style or class files, by file name, that must have been loaded, such as `neurips_2025.sty`. */
  requiredStyleFiles: z.array(z.string().min(1)).default([]),
  /** Overfull box bound in points; the configured `overfullBoundPt` is the upper limit. */
  overfullBoundPt: z.number().positive().optional(),
}).strict()

/** Validated artifact of the `latex-compile-log` verifier. */
export type LatexLogArtifact = z.infer<typeof latexLogSchema>

/** TeX wraps its transcript at this many characters; a line that long continues on the next one. */
const TEX_LINE_WIDTH = 79

/** One logical transcript line with the number of the physical line it starts on. */
export interface TexLogLine {
  /** One-based physical line number where the logical line starts. */
  readonly line: number
  /** Logical line text. */
  readonly text: string
}

/**
 * Join transcript lines that TeX wrapped at its line width.
 * @param text - raw `.log` text.
 * @returns the logical lines.
 */
export function unwrapTexLog(text: string): readonly TexLogLine[] {
  const logical: TexLogLine[] = []
  let current = ''
  let start = 1
  text.split(/\r?\n/).forEach((line, index) => {
    if (current === '') start = index + 1
    current += line
    if (line.length >= TEX_LINE_WIDTH) return
    logical.push({ line: start, text: current })
    current = ''
  })
  if (current !== '') logical.push({ line: start, text: current })
  return logical
}

const REFERENCE = /(?:LaTeX|Package \w+) Warning: Reference `([^']*)' on page (\d+) undefined on input line (\d+)/
const CITATION = /(?:LaTeX|Package \w+) Warning: Citation `([^']*)' on page (\d+) undefined on input line (\d+)/
const MISSING_GLYPH = /Missing character: There is no (.+?) in font ([^!]+)!/
const OVERFULL = /Overfull \\([hv])box \(([0-9.]+)pt too (?:wide|high)\)(.*)/
const OVERFULL_LINES = /at lines? (\d+)/
const LATEX_ERROR = /^! (.+)/
const MISSING_STYLE = /File [`'](.+?\.(?:sty|cls))' not found/
const PAGES = /Output written on .*? \((\d+) pages?/
const LOADED_STYLE = /\(([^()\s]*?[/\\]?([^/\\()\s]+\.(?:sty|cls)))/g
const BIB_MISSING_ENTRY = /Warning--I didn't find a database entry for "(.+?)"/
const BIB_OPEN_FAILURE = /I couldn't open (?:database|style) file (\S+)/
const BIB_NO_CITATIONS = /Warning--I found no \\citation commands/
const BIB_WARNING = /^Warning--(.+)/
const BIB_ERRORS = /^\(There (?:was|were) (\d+) error messages?\)/

function checkTexLog(artifact: LatexLogArtifact, text: string, label: string, bound: number, findings: FindingCollector): void {
  const loaded = new Set<string>()
  let pages: number | undefined
  for (const { line: lineNumber, text: line } of unwrapTexLog(text)) {
    const location = `${label}:${lineNumber}`
    const reference = REFERENCE.exec(line)
    if (reference !== null) findings.add({ code: 'UNDEFINED_REFERENCE', message: `reference "${reference[1]}" is undefined (page ${reference[2]}, input line ${reference[3]})`, location })
    const citation = CITATION.exec(line)
    if (citation !== null) findings.add({ code: 'UNDEFINED_CITATION', message: `citation "${citation[1]}" is undefined (page ${citation[2]}, input line ${citation[3]})`, location })
    const glyph = MISSING_GLYPH.exec(line)
    if (glyph !== null) findings.add({ code: 'MISSING_GLYPH', message: `no glyph for ${glyph[1]} in font ${glyph[2]}`, location })
    const overfull = OVERFULL.exec(line)
    if (overfull !== null && Number(overfull[2]) > bound) {
      const lines = OVERFULL_LINES.exec(group(overfull, 3))
      const where = lines === null ? '' : ` at input line ${lines[1]}`
      findings.add({ code: 'OVERFULL_BOX', message: `an overfull ${overfull[1] === 'h' ? 'hbox' : 'vbox'} of ${overfull[2]}pt exceeds the ${bound}pt bound${where}`, location })
    }
    const error = LATEX_ERROR.exec(line)
    if (error !== null) {
      const style = MISSING_STYLE.exec(group(error, 1))
      if (style === null) findings.add({ code: 'TEX_ERROR', message: clip(scrubPaths(group(error, 1)), 300), location })
      else findings.add({ code: 'STYLE_FILE_MISSING', message: `style file ${style[1]} was not found`, location })
    }
    const pageCount = PAGES.exec(line)
    if (pageCount !== null) pages = Number(pageCount[1])
    for (const style of line.matchAll(LOADED_STYLE)) loaded.add(group(style, 2))
  }
  if (pages === undefined) findings.add({ code: 'NO_OUTPUT', message: 'the transcript reports no output file; the build did not finish' })
  else {
    if (artifact.maxPages !== undefined && pages > artifact.maxPages) findings.add({ code: 'TOO_MANY_PAGES', message: `the document has ${pages} pages, above the limit of ${artifact.maxPages}` })
    if (artifact.minPages !== undefined && pages < artifact.minPages) findings.add({ code: 'TOO_FEW_PAGES', message: `the document has ${pages} pages, below the minimum of ${artifact.minPages}` })
  }
  for (const required of artifact.requiredStyleFiles) {
    if (!loaded.has(required)) findings.add({ code: 'STYLE_FILE_NOT_LOADED', message: `style file ${required} was not loaded` })
  }
}

function checkBlg(text: string, label: string, findings: FindingCollector): void {
  text.split(/\r?\n/).forEach((line, index) => {
    const location = `${label}:${index + 1}`
    const entry = BIB_MISSING_ENTRY.exec(line)
    if (entry !== null) findings.add({ code: 'BIB_ENTRY_MISSING', message: `no database entry for "${entry[1]}"`, location })
    else if (BIB_NO_CITATIONS.test(line)) findings.add({ code: 'BIB_NO_CITATIONS', message: 'BibTeX found no \\citation commands', location })
    else {
      const warning = BIB_WARNING.exec(line)
      if (warning !== null) findings.add({ code: 'BIB_WARNING', message: clip(scrubPaths(group(warning, 1)), 300), location })
    }
    const open = BIB_OPEN_FAILURE.exec(line)
    if (open !== null) findings.add({ code: 'BIB_FILE_MISSING', message: `BibTeX could not open ${open[1]?.replace(/^.*[\\/]/, '')}`, location })
    const errors = BIB_ERRORS.exec(line)
    if (errors !== null) findings.add({ code: 'BIB_ERRORS', message: `BibTeX reported ${errors[1]} error message(s)`, location })
  })
}

/** The `latex-compile-log` verifier. */
export const latexLogVerifier: Verifier<LatexLogArtifact> = {
  schema: latexLogSchema,
  async run(artifact, runtime): Promise<Verdict> {
    const log = await loadText(artifact.log, runtime)
    const blg = artifact.blg === undefined ? undefined : await loadText(artifact.blg, runtime)
    const bound = Math.min(artifact.overfullBoundPt ?? runtime.settings.overfullBoundPt, runtime.settings.overfullBoundPt)
    const findings = new FindingCollector(runtime.settings.maxFindings)
    checkTexLog(artifact, log.text, log.label, bound, findings)
    if (blg !== undefined) checkBlg(blg.text, blg.label, findings)
    return deterministicVerdict(findings, { label: log.label, content: blg === undefined ? log.text : `${log.text}\n${blg.text}` })
  },
}
