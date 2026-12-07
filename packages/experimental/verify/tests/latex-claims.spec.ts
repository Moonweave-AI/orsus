import { ClaimId, EvidenceActorId, hashContent, type EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import { parse } from '@unified-latex/unified-latex-util-parse'
import { afterEach, describe, expect, it } from 'vitest'
import { argsOf, definedMacros, lineOf } from '../src/builtins/latex-claims.ts'
import { bootVerify, callOptions, rejectedCode, type BootedVerify } from './support/harness.ts'

let booted: BootedVerify | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const GENERATED = String.raw`\newcommand{\accMain}{90.8}
\providecommand\accAblation{88.1}
\def\seedCount{5}`

const MANUSCRIPT = String.raw`\documentclass{article}
\begin{document}
\begin{abstract}
Our method reaches \accMain\% accuracy, beating the baseline by \accAblation{} points.
\end{abstract}
\section{Results}
Table~\ref{tab:main} lists the 3 datasets we used in 2024.
\begin{table}
\caption{Accuracy over \seedCount{} seeds.}
\label{tab:main}
\begin{tabular}{lcc}
Method & Acc. & Std. \\
Ours & \textbf{\accMain} & $\pm$ \accAblation \\
Base & 85 & \multicolumn{1}{c}{1.2} \\
\input{generated/rows}
\end{tabular}
\end{table}
\end{document}`

const CLAIM_TEXTS = { accMain: 'Main accuracy is 90.8.', accAblation: 'Ablation accuracy is 88.1.', seedCount: 'Five seeds were run.' }

async function seedClaims(evidence: EvidenceService, statuses: Partial<Record<keyof typeof CLAIM_TEXTS, 'supported' | 'retracted' | 'contradicted' | 'unverified'>> = {}): Promise<Record<string, string>> {
  const claims: Record<string, string> = {}
  for (const [macro, text] of Object.entries(CLAIM_TEXTS) as [keyof typeof CLAIM_TEXTS, string][]) {
    const claim = await evidence.addClaim({ text, kind: 'number', confidence: 1, createdBy: { kind: 'system', id: EvidenceActorId('analysis') }, session: SessionId('session-analysis'), seq: 1, status: statuses[macro] ?? 'supported', verifier: 'executable' })
    claims[macro] = claim.id
  }
  return claims
}

interface RunResult {
  readonly codes: string[]
  readonly messages: string[]
  readonly locations: (string | undefined)[]
  readonly status: string
}

async function run(
  artifact: (claims: Record<string, string>) => Record<string, unknown>,
  statuses: Parameters<typeof seedClaims>[1] = {},
  config = {},
): Promise<RunResult> {
  booted = await bootVerify({ config })
  const claims = await seedClaims(booted.ctx.evidence, statuses)
  const result = await booted.verifiers.verifyDetailed('latex-claim-consistency', artifact(claims), callOptions())
  await booted.dispose()
  booted = undefined
  const { findings, status } = result
  return {
    codes: findings.map(finding => finding.code),
    messages: findings.map(finding => finding.message),
    locations: findings.map(finding => finding.location),
    status,
  }
}

const files = [{ text: MANUSCRIPT, label: 'main.tex' }]
const generated = [{ text: GENERATED, label: 'generated/macros.tex' }]

describe('latex-claim-consistency verifier', () => {
  it('names the literal numbers in tables and headline claims, and ignores prose and macro-generated numbers', async () => {
    const result = await run(claims => ({ files, generated, claims }))
    expect(result.status).toBe('contradicted')
    expect(result.codes).toEqual(['LITERAL_NUMBER', 'LITERAL_NUMBER'])
    expect(result.messages).toEqual([
      'literal number 85 in a table does not come from a generated macro',
      'literal number 1.2 in a table does not come from a generated macro',
    ])
    expect(result.locations).toEqual(['main.tex:14', 'main.tex:14'])
  })

  it('accepts a manuscript whose table and abstract numbers all come from generated macros', async () => {
    const clean = MANUSCRIPT.replace('Base & 85 & \\multicolumn{1}{c}{1.2}', 'Base & \\accAblation & \\multicolumn{1}{c}{\\accMain}')
    const result = await run(claims => ({ files: [{ text: clean, label: 'main.tex' }], generated, claims }))
    expect(result).toMatchObject({ status: 'supported', codes: [] })
  })

  it('rejects a literal number in the abstract', async () => {
    const dirty = MANUSCRIPT.replace('reaches \\accMain\\%', 'reaches 91.2\\%')
    const clean = dirty.replace('Base & 85 & \\multicolumn{1}{c}{1.2}', 'Base & \\accAblation & \\accMain')
    const result = await run(claims => ({ files: [{ text: clean, label: 'main.tex' }], generated, claims }))
    expect(result.codes).toEqual(['LITERAL_NUMBER'])
    expect(result.messages[0]).toBe('literal number 91.2 in a headline claim does not come from a generated macro')
    expect(result.locations[0]).toBe('main.tex:4')
  })

  it('treats a number inside a table nested in an abstract as a table value and finds numbers in math and bold cells', async () => {
    const text = String.raw`\begin{abstract}\begin{tabular}{c}$7.5$ \\ \textbf{8} \\ \mbox{9} \\ v2 \\ \end{tabular} after 4\end{abstract}`
    const result = await run(claims => ({ files: [{ text, label: 'a.tex' }], generated, claims }))
    expect(result.messages).toEqual([
      'literal number 7.5 in a table does not come from a generated macro',
      'literal number 8 in a table does not come from a generated macro',
      'literal number 9 in a table does not come from a generated macro',
      'literal number 4 in a headline claim does not come from a generated macro',
    ])
  })

  it('honors the configured environments and exempt literals', async () => {
    const text = String.raw`\begin{results}We reach 12 and 99.\end{results}\begin{abstract}Run 2024 only.\end{abstract}`
    const result = await run(claims => ({ files: [{ text, label: 'a.tex' }], generated, claims }), {}, { headlineEnvironments: ['results'], exemptLiterals: ['99'] })
    expect(result.messages).toEqual(['literal number 12 in a headline claim does not come from a generated macro'])
  })

  it('fails on a macro whose claim is retracted, contradicted, or unverified', async () => {
    const clean = MANUSCRIPT.replace('Base & 85 & \\multicolumn{1}{c}{1.2}', 'Base & \\accAblation & \\accMain')
    const artifact = (claims: Record<string, string>): Record<string, unknown> => ({ files: [{ text: clean, label: 'main.tex' }], generated, claims })

    const retracted = await run(artifact, { accMain: 'retracted' })
    expect(retracted.codes).toEqual(['MACRO_RETRACTED', 'MACRO_RETRACTED', 'MACRO_RETRACTED'])
    expect(retracted.messages[0]).toBe('the claim behind \\accMain is retracted')
    expect(retracted.locations[0]).toBe('main.tex:4')
    expect((await run(artifact, { seedCount: 'contradicted' })).codes).toEqual(['MACRO_CONTRADICTED'])
    expect((await run(artifact, { accAblation: 'unverified' })).codes).toEqual(['MACRO_UNVERIFIED', 'MACRO_UNVERIFIED', 'MACRO_UNVERIFIED'])
    expect((await run(artifact, { accAblation: 'unverified' }, { allowUnverifiedMacros: true })).codes).toEqual([])
  })

  it('fails on a generated macro with no claim, or a claim missing from the ledger', async () => {
    const clean = MANUSCRIPT.replace('Base & 85 & \\multicolumn{1}{c}{1.2}', 'Base & \\accAblation & \\accMain')
    const unlinked = await run(claims => ({ files: [{ text: clean, label: 'main.tex' }], generated, claims: { accMain: claims.accMain, accAblation: claims.accAblation } }))
    expect(unlinked.codes).toEqual(['MACRO_UNLINKED'])
    expect(unlinked.messages[0]).toBe('generated macro \\seedCount has no claim in the evidence ledger')

    const missing = await run(claims => ({ files: [{ text: clean, label: 'main.tex' }], generated, claims: { ...claims, seedCount: ClaimId(`claim-${hashContent('absent')}`) } }))
    expect(missing.codes).toEqual(['MACRO_CLAIM_MISSING'])
  })

  it('takes macro names from the claims map when no generated file is listed', async () => {
    const text = String.raw`\begin{abstract}Gain \accMain.\end{abstract}`
    const result = await run(claims => ({ files: [{ text, label: 'a.tex' }], claims: { accMain: claims.accMain } }))
    expect(result.codes).toEqual([])
  })

  it('reads manuscript and generated files from the environment', async () => {
    booted = await bootVerify({ files: { 'paper/main.tex': '\\begin{abstract}Gain 5.\\end{abstract}', 'paper/generated/macros.tex': '\\newcommand{\\gain}{5}' } })
    const result = await booted.verifiers.verifyDetailed('latex-claim-consistency', { files: [{ path: 'paper/main.tex' }], generated: [{ path: 'paper/generated/macros.tex' }] }, callOptions())
    expect(result.findings[0]).toMatchObject({ code: 'LITERAL_NUMBER', location: 'paper/main.tex:1' })
    const [link] = booted.ctx.evidence.linksOf(result.claimId)
    expect(booted.ctx.evidence.getSource(link!.sourceId)?.locator).toBe('paper/main.tex')
  })

  it('checks every manuscript file and locates a finding in the file that holds it', async () => {
    const appendix = String.raw`\begin{tabular}{c}
7.7 \\
\end{tabular}`
    const result = await run(claims => ({ files: [{ text: '\\accMain', label: 'main.tex' }, { text: appendix, label: 'appendix.tex' }], generated, claims }))
    expect(result.locations).toEqual(['appendix.tex:2'])
  })

  it('rejects an artifact without manuscript files and surfaces an unreadable file', async () => {
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('latex-claim-consistency', { files: [] }, callOptions()))).toBe('VERIFY_ARTIFACT_INVALID')
    expect(await rejectedCode(booted.verifiers.verify('latex-claim-consistency', { files: [{ path: 'gone.tex' }] }, callOptions()))).toBe('VERIFY_FILE_UNREADABLE')
  })
})

describe('scanning', () => {
  it('skips comments, verbatim text, and macros without arguments inside a table', async () => {
    const text = String.raw`\begin{tabular}{c}
\hline
% 12 in a comment
\verb|34| \textbf 5 \\
\begin{verbatim}67\end{verbatim}
\end{tabular}`
    const result = await run(claims => ({ files: [{ text, label: 'a.tex' }], generated, claims }))
    expect(result.messages).toEqual(['literal number 5 in a table does not come from a generated macro'])
  })

  it('reports macros used inside figure captions and other arguments of plain text', async () => {
    const text = String.raw`\caption{Gain of \accMain\ points}`
    const result = await run(claims => ({ files: [{ text, label: 'a.tex' }], generated, claims }), { accMain: 'retracted' })
    expect(result.codes).toEqual(['MACRO_RETRACTED'])
  })

  it('reads arguments and lines defensively', () => {
    const [macro] = parse(String.raw`\hline`).content
    const [located] = parse('x').content
    expect(macro?.type === 'macro' ? argsOf(macro) : undefined).toEqual([])
    expect(located === undefined ? undefined : lineOf(located)).toBe(1)
    expect(lineOf({ type: 'whitespace' })).toBe(0)
  })
})

describe('definedMacros', () => {
  it('finds macros defined by the common defining commands', () => {
    const source = String.raw`\newcommand{\a}{1}\renewcommand*{\b}[1]{#1}\providecommand\c{2}\DeclareRobustCommand{\d}{3}\def\e{4}\gdef\f{5}\newcommand{x}{y}\def{g}
{\newcommand{\inner}{6}}\def`
    expect([...definedMacros(parse(source))].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'inner'])
  })
})
