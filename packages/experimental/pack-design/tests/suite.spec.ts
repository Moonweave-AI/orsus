import { describe, expect, it } from 'vitest'
import { gradeDesignAnswer, loadDesignRubric, packName } from '../src/index.ts'
import suite, { gradeDesignTask, loadDesignPackSuite } from '../src/suite.ts'

describe('the design pack evaluation suite and keyless grader', () => {
  it('names itself, loads the anchored rubric, and declares tasks, thresholds, and cost estimates', async () => {
    expect(packName).toBe('design')
    expect(suite).toMatchObject({ id: 'pack-design', thresholds: { minPassRate: 0.8, maxCostUsd: 1.5 } })
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(tasks.length).toBeGreaterThanOrEqual(5)
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeCloseTo(tasks.length * 0.15)

    const limited = await suite.loadTasks({ limit: 2, signal: new AbortController().signal })
    expect(limited).toHaveLength(2)

    const asyncSuite = await loadDesignPackSuite()
    expect(asyncSuite.id).toBe(suite.id)

    const rubric = loadDesignRubric()
    expect(rubric.dimensions).toHaveLength(4)
    const totalWeight = rubric.dimensions.reduce((sum, dim) => sum + dim.weight, 0)
    expect(totalWeight).toBeCloseTo(1, 5)
    for (const dimension of rubric.dimensions) {
      expect(dimension.anchors.map(anchor => anchor.score)).toEqual([1, 3, 5])
    }
  })

  it('deterministically passes compliant DTCG + WCAG/APCA token answers and rejects failing contrast or broken aliases', async () => {
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    const brandTask = tasks.find(task => task.id === 'dtcg-brand-tokens')!
    const validTokens = {
      color: {
        $type: 'color',
        white: { $value: '#ffffff' },
        slate50: { $value: '#f8fafc' },
        slate700: { $value: '#334155' },
        slate900: { $value: '#0f172a' },
        blue700: { $value: '#1d4ed8' },
      },
      surface: {
        $type: 'color',
        default: { $value: '{color.white}' },
        subtle: { $value: '{color.slate50}' },
      },
      text: {
        $type: 'color',
        primary: { $value: '{color.slate900}' },
        secondary: { $value: '{color.slate700}' },
        onAccent: { $value: '{color.white}' },
      },
      accent: {
        $type: 'color',
        primary: { $value: '{color.blue700}' },
      },
    }

    const passGrade = await gradeDesignTask({
      context: { task: brandTask } as never,
      transcript: { answer: `\`\`\`json\n${JSON.stringify(validTokens, null, 2)}\n\`\`\`` } as never,
    })
    expect(passGrade).toEqual({ passed: true, score: 1 })

    const lowContrastTokens = structuredClone(validTokens)
    lowContrastTokens.color.slate700.$value = '#cbd5e1'
    const failReport = gradeDesignAnswer(brandTask, `\`\`\`json\n${JSON.stringify(lowContrastTokens)}\n\`\`\``)
    expect(failReport.passed).toBe(false)
    expect(failReport.checks.find(check => check.check === 'wcag-apca-contrast')?.passed).toBe(false)
  })

  it('deterministically grades SVG icon hygiene and prototype rubric sections', () => {
    const iconTask = {
      id: 'svg-icon-set-hygiene',
      data: { kind: 'svg-icons', minSvgCount: '2', expectedViewBox: '0 0 24 24', requireCurrentColor: 'true' },
    }
    const cleanIcons = [
      '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/></svg>\n```',
      '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16"/></svg>\n```',
    ].join('\n')
    expect(gradeDesignAnswer(iconTask, cleanIcons).passed).toBe(true)

    const dirtyIcons = [
      '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke="#111111"><circle cx="11" cy="11" r="7"/></svg>\n```',
      '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke="currentColor"><!-- bloat --><path d="M4 6h16"/></svg>\n```',
    ].join('\n')
    expect(gradeDesignAnswer(iconTask, dirtyIcons).passed).toBe(false)

    const protoTask = {
      id: 'prototype-critique-rubric',
      data: {
        kind: 'prototype-rubric',
        minTokens: '6',
        minAliases: '2',
        requiredTokens: 'surface.page,text.body,accent.cta,text.onCta',
        contrastPairs: 'text.body/surface.page|normal-text;text.onCta/accent.cta|normal-text',
        wcagLevel: 'AA',
        requiredSections: 'Visual hierarchy,Alignment and spacing,Overflow and clipping,Typography and contrast,Interactive affordance',
      },
    }
    const protoAnswer = [
      '```json',
      JSON.stringify({
        color: { $type: 'color', white: { $value: '#ffffff' }, ink: { $value: '#0f172a' }, blue: { $value: '#1d4ed8' } },
        surface: { page: { $value: '{color.white}' } },
        text: { body: { $value: '{color.ink}' }, onCta: { $value: '{color.white}' } },
        accent: { cta: { $value: '{color.blue}' } },
      }),
      '```',
      '## Visual hierarchy\nClear H1 and primary button.',
      '## Alignment and spacing\n8px grid.',
      '## Overflow and clipping\nVerified at 1280x800 and 390x844.',
      '## Typography and contrast\nAll pairs verified above 4.5:1.',
      '## Interactive affordance\nFocus rings and hover states defined.',
    ].join('\n')
    expect(gradeDesignAnswer(protoTask, protoAnswer)).toMatchObject({ passed: true, score: 1 })
  })
})
