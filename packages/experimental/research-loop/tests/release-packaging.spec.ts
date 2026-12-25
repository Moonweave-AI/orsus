import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  CredentialProvider,
  credentialKey,
  type CredentialInfo,
  type CredentialKey,
  type CredentialRecord,
  type CredentialRecordEntry,
  type CredentialRecordInfo,
  type CredentialRef,
  type ResolvedCredential,
} from '@moonweaveai/orsus-credentials'
import { RO_CRATE_CONTEXT, RO_CRATE_DESCRIPTOR_ID, RO_CRATE_SPECIFICATION } from '@moonweaveai/orsus-experimental-evidence'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config,
  DefaultReleasePackager,
  RELEASE_UPLOAD_TARGETS,
  ResearchLoopError,
  buildArxivPackage,
  buildReproRepository,
  createResearchLoopPlugin,
  createSubprocessArxivCleanerPort,
  createSubprocessArxivCompilerPort,
  createSubprocessLatexpandPort,
  scanArxivPackage,
  resolveResearchLoopSettings,
  stripLatexComments,
  validateRoCrateDocument,
  type ArxivCompileRequest,
  type ArxivCompilerPort,
  type PublishApprovalRecord,
  type ReleaseCredentialGrant,
  type ReleaseFileEntry,
  type ReleaseUploadReceipt,
  type ReleaseUploadTarget,
  type ReleaseUploadTransportRequest,
  type ReleaseUploaderPort,
} from '../src/index.ts'
import type { EvidenceService } from '@moonweaveai/orsus-experimental-evidence'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  TEST_ACTOR,
  TEST_AGENT_REF,
  TEST_HUMAN,
  TEST_SESSION,
  bootResearchLoop,
  completeRunInput,
  rejectedWith,
  type BootedResearchLoop,
} from './support/harness.ts'

const fixtures: BootedResearchLoop[] = []

afterEach(async () => {
  while (fixtures.length > 0) {
    await fixtures.pop()!.dispose()
  }
})

/** Minimal in-memory CredentialProvider double distinguishing owner-stored records/refs from ambient env refs. */
class TestCredentialProvider extends CredentialProvider {
  private readonly refs = new Map<string, ResolvedCredential>()
  private readonly records = new Map<string, CredentialRecord>()

  seedRef(name: string, value: string, source: string): void {
    this.refs.set(name, { value, source })
  }

  seedRecord(key: CredentialKey, record: CredentialRecord): void {
    this.records.set(key, record)
  }

  protected override resolveCredential(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    return Promise.resolve(this.refs.get(ref))
  }

  override describe(ref: CredentialRef): Promise<CredentialInfo> {
    const found = this.refs.get(ref)
    return Promise.resolve(found === undefined
      ? { configured: false, writable: true }
      : { configured: true, source: found.source, writable: true })
  }

  override set(ref: CredentialRef, value: string): Promise<void> {
    this.refs.set(ref, { value, source: 'file' })
    return Promise.resolve()
  }

  override unset(ref: CredentialRef): Promise<void> {
    this.refs.delete(ref)
    return Promise.resolve()
  }

  protected override readCredentialRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    return Promise.resolve(this.records.get(key))
  }

  override describeRecord(key: CredentialKey): Promise<CredentialRecordInfo> {
    const found = this.records.get(key)
    return Promise.resolve(found === undefined
      ? { configured: false, writable: true }
      : { configured: true, kind: found.kind, writable: true })
  }

  override listRecords(): Promise<readonly CredentialRecordEntry[]> {
    return Promise.resolve([...this.records.entries()].map(([key, rec]) => ({
      key: key as CredentialKey,
      kind: rec.kind,
    })))
  }

  protected override async modifyCredentialRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    const current = this.records.get(key)
    const next = await mutate(current)
    if (next !== undefined) this.records.set(key, next)
    return next ?? current
  }

  override deleteRecord(key: CredentialKey): Promise<void> {
    this.records.delete(key)
    return Promise.resolve()
  }
}

function sampleManuscriptFiles(): readonly ReleaseFileEntry[] {
  return [
    {
      path: 'main.tex',
      content: [
        '% INTERNAL DRAFT NOTE: remove before submission!',
        '\\documentclass{article}',
        '\\usepackage{neurips_local}',
        '\\graphicspath{{images/}}',
        '\\begin{document}',
        '\\title{Sparse Routing Under Fixed Compute}',
        '\\maketitle',
        '\\input{sections/intro}',
        '\\include{sections/experiments}',
        '\\bibliographystyle{plain}',
        '\\bibliography{refs}',
        '\\end{document}',
      ].join('\n'),
    },
    {
      path: 'sections/intro.tex',
      content: [
        '\\section{Introduction} % reviewer reminder: tighten claim',
        'Our method reaches 94.2\\% accuracy with 40\\% lower FLOPs. \\\\ % trailing break comment',
        'Inline verbatim keeps percents: \\verb|100% literal % kept|.',
        '\\begin{verbatim}',
        '% literal comment inside verbatim must survive',
        'echo "100% done"',
        '\\end{verbatim}',
        '\\begin{lstlisting}',
        '# code listing % comment preserved',
        '\\end{lstlisting}',
        '\\begin{comment}',
        'Secret internal scratchpad block that must be stripped completely.',
        '\\end{comment}',
      ].join('\n'),
    },
    {
      path: 'sections/experiments.tex',
      content: [
        '\\section{Experiments}',
        '% \\includegraphics{figures/unused_commented.png}',
        '\\includegraphics[width=0.9\\linewidth]{figures/scaling_curve}',
        '\\includegraphics{ablation}',
      ].join('\n'),
    },
    {
      path: 'main.bbl',
      content: [
        '% Generated by BibTeX — strip this header comment',
        '\\begin{thebibliography}{1}',
        '\\bibitem{sparse2024} A. Researcher. Sparse Routing. 2024.',
        '\\end{thebibliography}',
      ].join('\n'),
    },
    {
      path: 'neurips_local.sty',
      content: [
        '% Local style helper comment',
        '\\ProvidesPackage{neurips_local}',
      ].join('\n'),
    },
    {
      path: 'figures/scaling_curve.pdf',
      content: new Uint8Array(Buffer.from('%PDF-1.4\nclean scaling plot\n%%EOF')),
    },
    {
      path: 'images/ablation.png',
      content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
    },
    // Seeded unreferenced figures and stray workspace artifacts that MUST be excluded.
    {
      path: 'figures/unused_draft.png',
      content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xde, 0xad, 0xbe, 0xef]),
    },
    {
      path: 'figures/unused_commented.png',
      content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]),
    },
    {
      path: 'refs.bib',
      content: '@article{sparse2024, title={Sparse Routing}, year={2024}}',
    },
  ]
}

function sampleReproFiles(): readonly ReleaseFileEntry[] {
  return [
    { path: 'src/train.py', content: 'print("deterministic training")\n' },
    { path: 'configs/sparse.yaml', content: 'top_k: 2\nseed: 42\n' },
    { path: 'scripts/reproduce.sh', content: '#!/usr/bin/env bash\nuv run python src/train.py\n' },
    { path: 'uv.lock', content: 'version = 1\n' },
    { path: 'LICENSE', content: 'MIT License\n' },
    { path: 'MODEL_CARD.md', content: '# Model Card\nTrained on public benchmark data.\n' },
    { path: 'DATASET_CARD.md', content: '# Dataset Card\nCurated evaluation split.\n' },
    // Seeded scratch checkpoints, spilled logs, and local credentials that MUST be excluded.
    { path: 'model.ckpt', content: new Uint8Array([1, 2, 3, 4]) },
    { path: 'weights/best.pt', content: new Uint8Array([5, 6, 7, 8]) },
    { path: 'weights/final.safetensors', content: new Uint8Array([9, 10]) },
    { path: 'checkpoints/step_1000/state.bin', content: new Uint8Array([11, 12]) },
    { path: 'wandb/run-20240630/debug.txt', content: 'wandb scratch' },
    { path: 'tmp/scratch.json', content: '{}' },
    { path: 'spill.log', content: 'huge spilled stdout log' },
    { path: '.env', content: 'OPENAI_API_KEY=sk-secret-do-not-ship\n' },
    { path: '.env.local', content: 'HF_TOKEN=hf_secret_do_not_ship\n' },
    { path: 'secrets/deploy.key', content: 'private key' },
  ]
}

function createFakeArxivCompiler(compiledRequests: ArxivCompileRequest[], exitCode = 0): ArxivCompilerPort {
  return {
    compile(request) {
      compiledRequests.push(request)
      return Promise.resolve({
        exitCode,
        logText: exitCode === 0
          ? `This is pdfTeX (${request.texImage})\nOutput written on main.pdf (9 pages, 184220 bytes).`
          : '! LaTeX Error: Undefined control sequence.',
        texImage: request.texImage,
        pdfPath: 'main.pdf',
      })
    },
  }
}

describe('arXiv release package builder, cleaner, TeX Live compiler, and hygiene scanner (S6-7)', () => {
  it('flattens inputs, strips seeded % comments, keeps .bbl and referenced figures only, excludes unreferenced figures, and compiles cleanly in the arXiv TeX Live image (X10)', async () => {
    const compileRequests: ArxivCompileRequest[] = []
    const result = await buildArxivPackage(
      {
        entrypoint: 'main.tex',
        files: sampleManuscriptFiles(),
      },
      {
        texImage: 'texlive/texlive:TL2023-historic',
        compilerCommand: ['pdflatex', '-interaction=nonstopmode', '-halt-on-error'],
        timeoutMs: 60_000,
        compiler: createFakeArxivCompiler(compileRequests),
      },
    )

    // Entrypoint was flattened, comments stripped, and compiled cleanly in the arXiv TeX Live image.
    expect(result.inlinedFiles).toEqual(['sections/experiments.tex', 'sections/intro.tex'])
    expect(result.hygiene.clean).toBe(true)
    expect(result.compile.exitCode).toBe(0)
    expect(result.compile.texImage).toBe('texlive/texlive:TL2023-historic')
    expect(compileRequests).toHaveLength(1)
    expect(compileRequests[0]!.compilerCommand).toEqual(['pdflatex', '-interaction=nonstopmode', '-halt-on-error'])

    const assembledPaths = result.files.map(file => file.path)
    expect(assembledPaths).toEqual([
      'figures/scaling_curve.pdf',
      'images/ablation.png',
      'main.bbl',
      'main.tex',
      'neurips_local.sty',
    ])
    // Seeded unreferenced figures and raw .bib are strictly excluded!
    expect(assembledPaths).not.toContain('figures/unused_draft.png')
    expect(assembledPaths).not.toContain('figures/unused_commented.png')
    expect(result.excludedFiles).toContain('figures/unused_draft.png')
    expect(result.excludedFiles).toContain('figures/unused_commented.png')

    const mainTex = String(result.files.find(file => file.path === 'main.tex')!.content)
    // Seeded comments and comment environment are gone.
    expect(mainTex).not.toContain('INTERNAL DRAFT NOTE')
    expect(mainTex).not.toContain('reviewer reminder')
    expect(mainTex).not.toContain('trailing break comment')
    expect(mainTex).not.toContain('Secret internal scratchpad')
    expect(mainTex).not.toContain('unused_commented')
    // Escaped `\%`, `\verb|...|`, `verbatim`, and `lstlisting` contents survive intact!
    expect(mainTex).toContain('94.2\\% accuracy with 40\\% lower FLOPs')
    expect(mainTex).toContain('\\verb|100% literal % kept|')
    expect(mainTex).toContain('% literal comment inside verbatim must survive')
    expect(mainTex).toContain('# code listing % comment preserved')

    // `.bbl` and `.sty` header comments were stripped too.
    const mainBbl = String(result.files.find(file => file.path === 'main.bbl')!.content)
    expect(mainBbl).not.toContain('Generated by BibTeX')
    expect(mainBbl).toContain('\\bibitem{sparse2024}')

    // Non-zero arXiv compiler exit fails loud with RESEARCH_LOOP_PACKAGE_COMPILE_FAILED.
    await rejectedWith(
      buildArxivPackage(
        { entrypoint: 'main.tex', files: sampleManuscriptFiles() },
        {
          texImage: 'texlive/texlive:TL2023-historic',
          compilerCommand: ['pdflatex', '-interaction=nonstopmode', '-halt-on-error'],
          timeoutMs: 60_000,
          compiler: createFakeArxivCompiler([], 1),
        },
      ),
      'RESEARCH_LOOP_PACKAGE_COMPILE_FAILED',
    )
  })

  it('supports injectable latexpand flattener and arxiv_latex_cleaner / ALC-NG cleaner command ports', async () => {
    const called: string[] = []
    const result = await buildArxivPackage(
      {
        entrypoint: 'main.tex',
        files: [
          { path: 'main.tex', content: '\\documentclass{article}\n\\begin{document}\n\\input{body}\n\\end{document}\n' },
          { path: 'body.tex', content: 'Result 99\\% % secret note\n' },
        ],
      },
      {
        texImage: 'texlive/texlive:TL2023-historic',
        compilerCommand: ['pdflatex'],
        timeoutMs: 30_000,
        flattener: {
          flatten(req) {
            called.push(`latexpand:${req.entrypoint}`)
            return Promise.resolve('\\documentclass{article}\n\\begin{document}\nResult 99\\% % secret note\n\\end{document}\n')
          },
        },
        cleaner: {
          clean(req) {
            called.push(`alc-ng:${req.filePath}`)
            return Promise.resolve(stripLatexComments(req.tex))
          },
        },
        compiler: createFakeArxivCompiler([]),
      },
    )
    expect(called).toEqual(['latexpand:main.tex', 'alc-ng:main.tex'])
    expect(result.hygiene.clean).toBe(true)
  })

  it('runs latexpand, the comment cleaner, and the TeX compiler over real files through the subprocess runtime', async () => {
    const commands: (readonly string[])[] = []
    const workDirs: string[] = []
    // Stands in for the three programs: each reads or writes the files of its working directory as the real one does.
    const runtime = (program: (argv: readonly string[], cwd: string) => Promise<string>) => () => ({
      resolveExecutable: (name: string) => Promise.resolve(`/opt/tex/${name}`),
      spawn(options: { readonly argv: readonly string[]; readonly cwd: string }) {
        commands.push(options.argv.map(arg => arg.replace(options.cwd, '.')))
        workDirs.push(options.cwd)
        const output = program(options.argv, options.cwd)
        let stdout = ''
        return {
          done: output.then((text) => { stdout = text; return { exitCode: 0, signal: null, timedOut: false, aborted: false } }),
          waitForExit: () => Promise.resolve(),
          collected: { stdout: { readFrom: () => ({ text: stdout }) } },
        } as never
      },
    })
    const signal = new AbortController().signal

    const flattener = createSubprocessLatexpandPort(runtime((_argv, cwd) => readFile(join(cwd, 'parts/body.tex'), 'utf8')))
    await expect(flattener.flatten({ entrypoint: 'main.tex', files: new Map([['parts/body.tex', 'Expanded body']]), signal }))
      .resolves.toBe('Expanded body')

    const cleaner = createSubprocessArxivCleanerPort(runtime(async (argv, cwd) => {
      const source = await readFile(join(argv[1]!, 'paper/main.tex'), 'utf8')
      await mkdir(join(cwd, 'src_arXiv/paper'), { recursive: true })
      await writeFile(join(cwd, 'src_arXiv/paper/main.tex'), source.replace(' % private', ''), 'utf8')
      return ''
    }), 'alc-ng')
    await expect(cleaner.clean({ filePath: 'paper/main.tex', tex: 'Result % private', signal })).resolves.toBe('Result')

    const compiler = createSubprocessArxivCompilerPort(runtime(async (_argv, cwd) => {
      await writeFile(join(cwd, 'main.log'), `compiled ${await readFile(join(cwd, 'main.tex'), 'utf8')}`, 'utf8')
      return ''
    }))
    await expect(compiler.compile({
      entrypoint: 'main.tex', files: [{ path: 'main.tex', content: 'the paper' }], compilerCommand: ['pdflatex', '-halt-on-error'],
      texImage: 'texlive/texlive:TL2023-historic', timeoutMs: 30_000, signal,
    })).resolves.toMatchObject({ exitCode: 0, logText: 'compiled the paper', pdfPath: 'main.pdf' })

    expect(commands).toEqual([
      ['/opt/tex/latexpand', '--keep-comments', 'main.tex'],
      ['/opt/tex/alc-ng', './src'],
      ['/opt/tex/pdflatex', '-halt-on-error', 'main.tex'],
    ])
    await Promise.all(workDirs.map(dir => expect(stat(dir)).rejects.toThrow('ENOENT')))
  })

  it('scanArxivPackage catches deliberately injected % comments, .DS_Store / .git / \\pdfinfo / XMP metadata, and unreferenced files with RESEARCH_LOOP_PACKAGE_DIRTY', () => {
    const cleanFiles: ReleaseFileEntry[] = [
      {
        path: 'main.tex',
        content: '\\documentclass{article}\n\\begin{document}\nAccuracy 95\\%.\n\\includegraphics{fig1.pdf}\n\\end{document}\n',
      },
      {
        path: 'fig1.pdf',
        content: new Uint8Array(Buffer.from('%PDF-1.4\nclean\n%%EOF')),
      },
    ]
    expect(scanArxivPackage({ entrypoint: 'main.tex', files: cleanFiles }).clean).toBe(true)

    // 1. Injected `%` comment
    const withComment: ReleaseFileEntry[] = [
      { path: 'main.tex', content: '\\documentclass{article}\n% injected comment\n\\begin{document}\nHi\n\\end{document}\n' },
    ]
    const commentReport = scanArxivPackage({ entrypoint: 'main.tex', files: withComment }, { throwOnDirty: false })
    expect(commentReport.clean).toBe(false)
    expect(commentReport.findings.some(f => f.kind === 'leftover-comment')).toBe(true)
    expect(() => scanArxivPackage({ entrypoint: 'main.tex', files: withComment })).toThrow(ResearchLoopError)
    try {
      scanArxivPackage({ entrypoint: 'main.tex', files: withComment })
    } catch (error) {
      expect((error as ResearchLoopError).code).toBe('RESEARCH_LOOP_PACKAGE_DIRTY')
    }

    // 2. Hidden `.DS_Store`, `.git/HEAD`, `\pdfinfo`, and XMP/EXIF secrets
    const withHiddenMetadata: ReleaseFileEntry[] = [
      {
        path: 'main.tex',
        content: '\\documentclass{article}\n\\pdfinfo{/Author (Secret Reviewer)}\n\\begin{document}\n\\includegraphics{fig1.pdf}\n\\end{document}\n',
      },
      {
        path: 'fig1.pdf',
        content: new Uint8Array(Buffer.from('%PDF-1.4\n<x:xmpmeta>leaked</x:xmpmeta>\n%%EOF')),
      },
      { path: '.DS_Store', content: new Uint8Array([0, 0, 0, 1]) },
      { path: '.git/HEAD', content: 'ref: refs/heads/main\n' },
    ]
    const metaReport = scanArxivPackage({ entrypoint: 'main.tex', files: withHiddenMetadata }, { throwOnDirty: false })
    expect(metaReport.clean).toBe(false)
    expect(metaReport.findings.filter(f => f.kind === 'hidden-metadata').length).toBeGreaterThanOrEqual(4)
    expect(() => scanArxivPackage({ entrypoint: 'main.tex', files: withHiddenMetadata })).toThrow(ResearchLoopError)

    // 3. Unreferenced file injected into package
    const withUnreferenced: ReleaseFileEntry[] = [
      ...cleanFiles,
      { path: 'figures/stray_unreferenced.png', content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    ]
    const unrefReport = scanArxivPackage({ entrypoint: 'main.tex', files: withUnreferenced }, { throwOnDirty: false })
    expect(unrefReport.clean).toBe(false)
    expect(unrefReport.findings.some(f => f.kind === 'unreferenced-file' && f.file === 'figures/stray_unreferenced.png')).toBe(true)
    expect(() => scanArxivPackage({ entrypoint: 'main.tex', files: withUnreferenced })).toThrow(ResearchLoopError)
  })
})

describe('clean reproduction repository builder (S6-7)', () => {
  it('excludes scratch checkpoints, spilled logs, and .env secrets while verifying lockfile/Dockerfile, scripts, LICENSE, and model/dataset cards', () => {
    const defaultGlobs = Config({}).reproExcludedGlobs
    const built = buildReproRepository(
      {
        files: sampleReproFiles(),
        declaredPaths: ['src/', 'configs/', 'scripts/', 'uv.lock', 'LICENSE', 'MODEL_CARD.md', 'DATASET_CARD.md'],
        requiredCards: 'both',
      },
      defaultGlobs,
    )

    const includedPaths = built.files.map(file => file.path)
    expect(includedPaths).toEqual([
      'DATASET_CARD.md',
      'LICENSE',
      'MODEL_CARD.md',
      'configs/sparse.yaml',
      'scripts/reproduce.sh',
      'src/train.py',
      'uv.lock',
    ])
    expect(includedPaths).not.toContain('model.ckpt')
    expect(includedPaths).not.toContain('spill.log')
    expect(includedPaths).not.toContain('.env')
    expect(includedPaths).not.toContain('.env.local')
    expect(includedPaths).not.toContain('weights/best.pt')
    expect(includedPaths).not.toContain('weights/final.safetensors')
    expect(includedPaths).not.toContain('checkpoints/step_1000/state.bin')

    expect(built.manifest.lockfileOrContainer).toBe('uv.lock')
    expect(built.manifest.licensePath).toBe('LICENSE')
    expect(built.manifest.modelCardPath).toBe('MODEL_CARD.md')
    expect(built.manifest.datasetCardPath).toBe('DATASET_CARD.md')
    expect(built.manifest.reproductionScripts).toEqual(['scripts/reproduce.sh', 'src/train.py'])
    expect(built.manifest.treeSha256).toMatch(/^[a-f0-9]{64}$/u)

    // Also accepts `Dockerfile` or `pixi.lock` as the environment recipe.
    const withDockerfile = buildReproRepository(
      {
        files: [
          { path: 'Dockerfile', content: 'FROM python:3.12-slim\n' },
          { path: 'reproduce.py', content: 'print("ok")\n' },
          { path: 'LICENSE', content: 'Apache-2.0\n' },
          { path: 'DATASET_CARD.md', content: '# Dataset\n' },
        ],
      },
      defaultGlobs,
    )
    expect(withDockerfile.manifest.lockfileOrContainer).toBe('Dockerfile')

    // Missing lockfile/Dockerfile fails loud.
    expect(() => buildReproRepository(
      {
        files: [
          { path: 'scripts/reproduce.sh', content: 'echo ok\n' },
          { path: 'LICENSE', content: 'MIT\n' },
          { path: 'MODEL_CARD.md', content: '# Model\n' },
        ],
      },
      defaultGlobs,
    )).toThrow(ResearchLoopError)

    // Missing LICENSE fails loud.
    expect(() => buildReproRepository(
      {
        files: [
          { path: 'pixi.lock', content: 'version: 6\n' },
          { path: 'scripts/reproduce.sh', content: 'echo ok\n' },
          { path: 'MODEL_CARD.md', content: '# Model\n' },
        ],
      },
      defaultGlobs,
    )).toThrow(ResearchLoopError)

    // Missing both MODEL_CARD.md and DATASET_CARD.md fails loud with RESEARCH_LOOP_REPRO_INCOMPLETE.
    try {
      buildReproRepository(
        {
          files: [
            { path: 'uv.lock', content: 'version = 1\n' },
            { path: 'scripts/reproduce.sh', content: 'echo ok\n' },
            { path: 'LICENSE', content: 'MIT\n' },
          ],
        },
        defaultGlobs,
      )
      expect.unreachable('expected RESEARCH_LOOP_REPRO_INCOMPLETE')
    } catch (error) {
      expect(error).toBeInstanceOf(ResearchLoopError)
      expect((error as ResearchLoopError).code).toBe('RESEARCH_LOOP_REPRO_INCOMPLETE')
    }
  })
})

describe('end-to-end release packaging, RO-Crate 1.2 validation, and gated uploads (S6-7)', () => {
  it('assembles arXiv + repro + RO-Crate 1.2 with claims and frame.asOf disclosure, and gates uploads on human approval AND owner-granted non-ambient credentials across all five targets', async () => {
    const compileRequests: ArxivCompileRequest[] = []
    const uploadRequests: ReleaseUploadTransportRequest[] = []
    const uploader: ReleaseUploaderPort = {
      upload(request) {
        uploadRequests.push(request)
        return Promise.resolve<ReleaseUploadReceipt>({
          target: request.target,
          remoteId: `${request.target}-release-001`,
          url: `https://${request.target}.example.org/releases/001`,
          uploadedAt: 1_720_000_050_000,
          approvalId: request.approval.approvalId,
          credentialId: request.credential.credentialId,
          packageDigest: request.packageDigest,
        })
      },
    }

    const booted = await bootResearchLoop({
      ports: {
        arxivCompiler: createFakeArxivCompiler(compileRequests),
        releaseUploader: uploader,
      },
    })
    fixtures.push(booted)
    const { ctx, researchLoop, evidence } = booted

    // Mount in-memory CredentialProvider on `ctx.credentials` to verify real credential seam integration.
    const credProvider = new TestCredentialProvider(ctx)
    credProvider.seedRef('AMBIENT_ARXIV_TOKEN', 'ambient-secret-must-be-refused', 'env')
    credProvider.seedRef('PROJECT_ENV_GH_TOKEN', 'dotenv-secret-must-be-refused', 'project-env')
    credProvider.seedRef('OWNER_ARXIV_TOKEN', 'owner-managed-arxiv-secret', 'file')
    credProvider.seedRecord(credentialKey('research-loop', 'github'), {
      kind: 'api-key',
      key: 'owner-record-github-secret',
    })
    credProvider.seedRecord(credentialKey('research-loop', 'huggingface'), {
      kind: 'grant',
      payload: { accessToken: 'owner-grant-hf-secret' },
    })
    credProvider.seedRecord(credentialKey('research-loop', 'openreview'), {
      kind: 'api-key',
      key: 'owner-record-openreview-secret',
    })
    credProvider.seedRecord(credentialKey('research-loop', 'zenodo'), {
      kind: 'api-key',
      key: 'owner-record-zenodo-secret',
    })

    // Record a verified result claim backed by a complete reproducibility tuple AND a retracted claim.
    const run = await evidence!.recordRun(completeRunInput('release-seed'))
    const runSource = await evidence!.addSource({
      kind: 'experiment-run',
      locator: run.id,
      contentHash: run.metricsHash!,
      excerpt: 'Sparse routing reached 94.2% accuracy at 40% lower FLOPs.',
    })
    const verifiedClaim = await evidence!.addClaim({
      text: 'Sparse routing achieves 94.2% accuracy with 40% lower FLOPs.',
      kind: 'result',
      confidence: 0.96,
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 1,
      status: 'supported',
      verifier: 'executable',
      sources: [{ sourceId: runSource.id, relation: 'supports' }],
    })
    const retractedClaim = await evidence!.addClaim({
      text: 'Preliminary buggy run achieved 99.9% accuracy.',
      kind: 'fact',
      confidence: 0.4,
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 2,
      status: 'supported',
      verifier: 'executable',
      sources: [{ sourceId: runSource.id, relation: 'supports' }],
    })
    await evidence!.setStatus(retractedClaim.id, 'retracted', {
      actor: TEST_ACTOR,
      note: 'Superseded by fixed preprocessing.',
    })

    const created = await researchLoop.createCampaign({
      title: 'Sparse Routing Release Campaign',
      question: 'Does sparse routing improve accuracy per FLOP before mid-2024?',
      asOf: '2024-06-30',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })
    const campaignId = created.campaign.id

    await researchLoop.addNode({
      campaignId,
      kind: 'analysis',
      title: 'Verified Empirical Summary',
      status: 'completed',
      claimIds: [verifiedClaim.id, retractedClaim.id],
      parentNodeIds: [created.campaign.activeFrameNodeId],
    })

    // Assemble full release bundle: arXiv + clean repro + RO-Crate 1.2.
    const packaged = await researchLoop.packageCampaign({
      campaignId,
      title: 'Sparse Routing v1.0 Release',
      target: 'arxiv',
      actor: TEST_ACTOR,
      arxiv: {
        entrypoint: 'main.tex',
        files: sampleManuscriptFiles(),
      },
      repro: {
        files: sampleReproFiles(),
        declaredPaths: ['src/', 'configs/', 'scripts/', 'uv.lock', 'LICENSE', 'MODEL_CARD.md', 'DATASET_CARD.md'],
      },
    })

    expect(packaged.includedClaimIds).toEqual([verifiedClaim.id])
    expect(packaged.excludedRetractedClaimIds).toEqual([retractedClaim.id])
    expect(packaged.cutoffDisclosure).toContain('2024-06-30')
    expect(packaged.arxiv?.hygiene.clean).toBe(true)
    expect(packaged.repro?.manifest.lockfileOrContainer).toBe('uv.lock')
    expect(packaged.packageDigest).toMatch(/^[a-f0-9]{64}$/u)

    // Verify RO-Crate 1.2 embeds verified claims, excludes retracted claims, discloses frame.asOf, and carries SHA-256 digests.
    expect(packaged.roCrate).toBeDefined()
    const crate = packaged.roCrate!.document
    expect(crate['@context']).toBe(RO_CRATE_CONTEXT)
    const validation = validateRoCrateDocument(crate, { expectedAsOf: '2024-06-30' })
    expect(validation).toEqual({ valid: true, errors: [] })
    const graphIds = new Set(crate['@graph'].map(node => (typeof node['@id'] === 'string' ? node['@id'] : '')))
    expect(graphIds.has(RO_CRATE_DESCRIPTOR_ID)).toBe(true)
    expect(graphIds.has('./')).toBe(true)
    expect(graphIds.has(`#${verifiedClaim.id}`)).toBe(true)
    expect(graphIds.has(`#${retractedClaim.id}`)).toBe(false)
    expect(graphIds.has(`#${run.id}`)).toBe(true)
    expect(graphIds.has('#release-arxiv')).toBe(true)
    expect(graphIds.has('#release-repro')).toBe(true)

    // Verify `validateRoCrateDocument` catches corrupted crates loudly.
    const badCrate = {
      '@context': 'https://example.org/wrong-context',
      '@graph': [
        { '@id': RO_CRATE_DESCRIPTOR_ID, '@type': 'CreativeWork', about: { '@id': './' }, conformsTo: { '@id': RO_CRATE_SPECIFICATION } },
        { '@id': './', '@type': 'Dataset', name: 'Broken', description: 'Missing ref', datePublished: '2024-06-30', license: { '@id': '#missing-license' } },
      ],
    }
    const badValidation = validateRoCrateDocument(badCrate, { expectedAsOf: '2024-06-30' })
    expect(badValidation.valid).toBe(false)
    expect(badValidation.errors.length).toBeGreaterThanOrEqual(3)

    const makeApproval = (target: ReleaseUploadTarget, overrides: Partial<PublishApprovalRecord> = {}): PublishApprovalRecord => ({
      approvalId: `appr-${target}-1`,
      actionClass: 'publish',
      approvedBy: TEST_HUMAN,
      campaignId,
      target,
      packageDigest: packaged.packageDigest,
      approvedAt: 1_720_000_000_000,
      expiresAt: 1_720_003_600_000,
      token: `sig-publish-${target}`,
      ...overrides,
    })

    const makeGrant = (
      credentialId: string,
      targets: readonly ReleaseUploadTarget[],
      overrides: Partial<ReleaseCredentialGrant> = {},
    ): ReleaseCredentialGrant => ({
      credentialId,
      grantedBy: TEST_HUMAN,
      allowedTargets: targets,
      ...overrides,
    })

    // HARD INVARIANT 1: Upload REFUSED without explicit human approval.
    await rejectedWith(
      researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target: 'arxiv',
        credentialGrant: makeGrant('OWNER_ARXIV_TOKEN', ['arxiv']),
      }),
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
    )

    // Refused when approved by an agent instead of a human.
    await rejectedWith(
      researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target: 'arxiv',
        approval: makeApproval('arxiv', { approvedBy: TEST_AGENT_REF }),
        credentialGrant: makeGrant('OWNER_ARXIV_TOKEN', ['arxiv']),
      }),
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
    )

    // Refused when approval targets a different destination or a stale/tampered package digest.
    await rejectedWith(
      researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target: 'github',
        approval: makeApproval('arxiv'),
        credentialGrant: makeGrant('research-loop/github', ['github']),
      }),
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
    )
    await rejectedWith(
      researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target: 'arxiv',
        approval: makeApproval('arxiv', { packageDigest: '0'.repeat(64) }),
        credentialGrant: makeGrant('OWNER_ARXIV_TOKEN', ['arxiv']),
      }),
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
    )

    // HARD INVARIANT 2: Upload REFUSED without owner-granted credential OR when credential comes from ambient env!
    await rejectedWith(
      researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target: 'arxiv',
        approval: makeApproval('arxiv'),
      }),
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
    )
    await rejectedWith(
      researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target: 'arxiv',
        approval: makeApproval('arxiv'),
        credentialGrant: makeGrant('OWNER_ARXIV_TOKEN', ['arxiv'], { grantedBy: TEST_AGENT_REF }),
      }),
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
    )
    await rejectedWith(
      researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target: 'arxiv',
        approval: makeApproval('arxiv'),
        credentialGrant: makeGrant('AMBIENT_ARXIV_TOKEN', ['arxiv']),
      }),
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
    )
    await rejectedWith(
      researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target: 'github',
        approval: makeApproval('github'),
        credentialGrant: makeGrant('PROJECT_ENV_GH_TOKEN', ['github']),
      }),
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
    )
    // Refused when credential grant does not authorize the requested target.
    await rejectedWith(
      researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target: 'zenodo',
        approval: makeApproval('zenodo'),
        credentialGrant: makeGrant('research-loop/github', ['github']),
      }),
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
    )

    // Zero transport calls executed during all refused attempts!
    expect(uploadRequests).toHaveLength(0)

    // Upload SUCCEEDS for all five targets ONLY when both valid human approval AND owner-granted non-ambient credential exist.
    const credentialByTarget: Record<ReleaseUploadTarget, string> = {
      arxiv: 'OWNER_ARXIV_TOKEN',
      github: 'research-loop/github',
      huggingface: 'research-loop/huggingface',
      openreview: 'research-loop/openreview',
      zenodo: 'research-loop/zenodo',
    }
    for (const target of RELEASE_UPLOAD_TARGETS) {
      const uploaded = await researchLoop.uploadReleasePackage({
        campaignId,
        packageNodeId: packaged.packageNode.id,
        target,
        approval: makeApproval(target),
        credentialGrant: makeGrant(credentialByTarget[target], [target]),
      })
      expect(uploaded.receipt.target).toBe(target)
      expect(uploaded.receipt.approvalId).toBe(`appr-${target}-1`)
      expect(uploaded.receipt.credentialId).toBe(credentialByTarget[target])
      expect(uploaded.receipt.packageDigest).toBe(packaged.packageDigest)
    }

    expect(uploadRequests).toHaveLength(5)
    // Verify secrets NEVER appear in durable campaign node metadata.
    const storedPackageNode = researchLoop.getNode(packaged.packageNode.id)!
    const serializedNode = JSON.stringify(storedPackageNode)
    expect(serializedNode).not.toContain('owner-managed-arxiv-secret')
    expect(serializedNode).not.toContain('owner-record-github-secret')
    expect(serializedNode).not.toContain('owner-grant-hf-secret')
    expect((storedPackageNode.metadata?.uploads as readonly unknown[]).length).toBe(5)
  })

  it('the built-in packager also serves as a releasePackager port, titling a release after its campaign', async () => {
    const mounted: { evidence?: EvidenceService | undefined } = {}
    const packager = new DefaultReleasePackager({
      settings: resolveResearchLoopSettings(Config({})),
      clock: createFakeClock(new Date(1_720_000_000_000)),
      getEvidence: () => mounted.evidence,
    })
    const booted = await bootResearchLoop({ ports: { releasePackager: packager } })
    fixtures.push(booted)
    mounted.evidence = booted.evidence
    const campaign = await booted.researchLoop.createCampaign({
      title: 'Ported Campaign', question: 'Does the port work?', createdBy: TEST_ACTOR, session: TEST_SESSION,
    })
    const built = await booted.researchLoop.packageCampaign({ campaignId: campaign.campaign.id, actor: TEST_ACTOR })
    expect(JSON.stringify(built)).toContain('Release: Ported Campaign')
  })

  it('rejects disallowed upload targets, supports custom ReleasePackagerPort overrides, and validates new release config fields loudly', async () => {
    // Disallowed target refused even with valid approval + credential.
    const restricted = await bootResearchLoop({
      config: { allowedUploadTargets: ['zenodo'] },
      ports: {
        releasePackager: {
          buildPackage: req => Promise.resolve({
            summary: `Custom package for ${req.snapshot.campaign.title}`,
            manifest: { custom: true, packageDigest: 'a'.repeat(64) },
          }),
        },
        releaseCredentials: {
          resolveCredential: () => Promise.resolve({ credentialId: 'owner/key', secret: 'tok', source: 'file' }),
        },
        releaseUploader: {
          upload: req => Promise.resolve({
            target: req.target,
            remoteId: 'remote-1',
            uploadedAt: 1,
            approvalId: req.approval.approvalId,
            credentialId: req.credential.credentialId,
            packageDigest: req.packageDigest,
          }),
        },
      },
    })
    fixtures.push(restricted)

    const camp = await restricted.researchLoop.createCampaign({
      title: 'Restricted Upload Campaign',
      question: 'Only zenodo enabled',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })
    const pkg = await restricted.researchLoop.packageCampaign({
      campaignId: camp.campaign.id,
      actor: TEST_ACTOR,
    })
    expect(pkg.manifest.custom).toBe(true)
    expect(pkg.packageDigest).toBe('a'.repeat(64))

    await rejectedWith(
      restricted.researchLoop.uploadReleasePackage({
        campaignId: camp.campaign.id,
        packageNodeId: pkg.packageNode.id,
        target: 'arxiv',
        approval: {
          approvalId: 'appr-1',
          actionClass: 'publish',
          approvedBy: TEST_HUMAN,
          campaignId: camp.campaign.id,
          target: 'arxiv',
          packageDigest: pkg.packageDigest,
          approvedAt: 1_720_000_000_000,
          token: 'tok-1',
        },
        credentialGrant: {
          credentialId: 'owner/key',
          grantedBy: TEST_HUMAN,
          allowedTargets: ['arxiv'],
        },
      }),
      'RESEARCH_LOOP_UPLOAD_TARGET_DISALLOWED',
    )

    // Invalid release config fails loud before opening storage.
    const ctx = new Context()
    const media = new MemoryStorageMedia()
    await mountMemoryStorageDomain(ctx, { media })

    await rejectedWith(
      ctx.plugin(createResearchLoopPlugin({}), Config({ arxivTexImage: 'bad image with spaces' })),
      'RESEARCH_LOOP_CONFIG_INVALID',
    )
    await rejectedWith(
      ctx.plugin(createResearchLoopPlugin({}), Config({ arxivCompilerCommand: ['   '] })),
      'RESEARCH_LOOP_CONFIG_INVALID',
    )
    await rejectedWith(
      ctx.plugin(
        createResearchLoopPlugin({}),
        Object.assign({}, Config({}), { allowedUploadTargets: ['arxiv', 'arxiv'] }),
      ),
      'RESEARCH_LOOP_CONFIG_INVALID',
    )
    await rejectedWith(
      ctx.plugin(
        createResearchLoopPlugin({}),
        Object.assign({}, Config({}), { allowedUploadTargets: ['bad target!'] }),
      ),
      'RESEARCH_LOOP_CONFIG_INVALID',
    )
    await ctx.fiber.dispose()
  })

  it('supports custom allowlisted upload targets while still strictly enforcing human publish approval, digest binding, and non-ambient credentials', async () => {
    const uploadRequests: ReleaseUploadTransportRequest[] = []
    const booted = await bootResearchLoop({
      config: {
        allowedUploadTargets: ['arxiv', 'internal-registry'],
      },
      ports: {
        releaseUploader: {
          upload(request) {
            uploadRequests.push(request)
            return Promise.resolve({
              target: request.target,
              remoteId: `${request.target}-sub-001`,
              url: `https://registry.internal.example/releases/${request.target}-sub-001`,
              uploadedAt: 1_720_000_090_000,
              approvalId: request.approval.approvalId,
              credentialId: request.credential.credentialId,
              packageDigest: request.packageDigest,
            })
          },
        },
      },
    })
    fixtures.push(booted)

    const credProvider = new TestCredentialProvider(booted.ctx)
    credProvider.seedRef('AMBIENT_CUSTOM_TOKEN', 'ambient-secret', 'env')
    credProvider.seedRecord(credentialKey('research-loop', 'internal-registry'), {
      kind: 'api-key',
      key: 'owner-custom-registry-secret',
    })

    const created = await booted.researchLoop.createCampaign({
      title: 'Custom Upload Target Campaign',
      question: 'Publish to internal registry with full approval and digest binding',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })
    const packaged = await booted.researchLoop.packageCampaign({
      campaignId: created.campaign.id,
      title: 'Internal Registry Release',
      target: 'internal-registry',
      actor: TEST_ACTOR,
    })

    const validApproval: PublishApprovalRecord = {
      approvalId: 'appr-internal-1',
      actionClass: 'publish',
      approvedBy: TEST_HUMAN,
      campaignId: created.campaign.id,
      target: 'internal-registry',
      packageDigest: packaged.packageDigest,
      approvedAt: 1_720_000_000_000,
      expiresAt: 1_720_003_600_000,
      token: 'sig-internal-1',
    }
    const validGrant: ReleaseCredentialGrant = {
      credentialId: 'research-loop/internal-registry',
      grantedBy: TEST_HUMAN,
      allowedTargets: ['internal-registry'],
    }

    // Missing approval is refused even on a custom target.
    await rejectedWith(
      booted.researchLoop.uploadReleasePackage({
        campaignId: created.campaign.id,
        packageNodeId: packaged.packageNode.id,
        target: 'internal-registry',
        credentialGrant: validGrant,
      }),
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
    )

    // Tampered digest binding is refused on a custom target.
    await rejectedWith(
      booted.researchLoop.uploadReleasePackage({
        campaignId: created.campaign.id,
        packageNodeId: packaged.packageNode.id,
        target: 'internal-registry',
        approval: { ...validApproval, packageDigest: 'f'.repeat(64) },
        credentialGrant: validGrant,
      }),
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
    )

    // Ambient credential is refused on a custom target.
    await rejectedWith(
      booted.researchLoop.uploadReleasePackage({
        campaignId: created.campaign.id,
        packageNodeId: packaged.packageNode.id,
        target: 'internal-registry',
        approval: validApproval,
        credentialGrant: {
          credentialId: 'AMBIENT_CUSTOM_TOKEN',
          grantedBy: TEST_HUMAN,
          allowedTargets: ['internal-registry'],
        },
      }),
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
    )

    // Unlisted custom target is refused.
    await rejectedWith(
      booted.researchLoop.uploadReleasePackage({
        campaignId: created.campaign.id,
        packageNodeId: packaged.packageNode.id,
        target: 'unlisted-registry',
        approval: { ...validApproval, target: 'unlisted-registry' },
        credentialGrant: { ...validGrant, allowedTargets: ['unlisted-registry'] },
      }),
      'RESEARCH_LOOP_UPLOAD_TARGET_DISALLOWED',
    )

    expect(uploadRequests).toHaveLength(0)

    // Valid human publish approval + exact digest + owner-granted non-ambient credential succeeds.
    const uploaded = await booted.researchLoop.uploadReleasePackage({
      campaignId: created.campaign.id,
      packageNodeId: packaged.packageNode.id,
      target: 'internal-registry',
      approval: validApproval,
      credentialGrant: validGrant,
    })
    expect(uploaded.receipt.target).toBe('internal-registry')
    expect(uploaded.receipt.packageDigest).toBe(packaged.packageDigest)
    expect(uploadRequests).toHaveLength(1)
  })
})
