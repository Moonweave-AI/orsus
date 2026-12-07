/**
 * Internal cited-report rubric evaluator scoring claim coverage, citation support,
 * independent-source verification, contradiction disclosure, and structural completeness.
 * @module @moonweaveai/cantilune-experimental-deep-research/rubric
 */

import type { Finding } from '@moonweaveai/cantilune-experimental-verify'
import type {
  CitedReportRubricCriterion,
  CitedReportRubricResult,
  DeepResearchReport,
} from './types.ts'

/** Parameters controlling the internal cited-report rubric evaluation. */
export interface CitedReportRubricOptions {
  /** Minimum independent source origins expected for `supported` claims. */
  readonly minIndependentSources: number
  /** Weighted score threshold in `(0, 1]` required to pass. */
  readonly passScore: number
}

/**
 * Evaluate a {@link DeepResearchReport} against the internal cited-report rubric.
 * Every finding sentence must cite registered claims, citations must pass the citation verifier,
 * `supported` claims must meet `minIndependentSources`, and contradictions must be disclosed
 * explicitly in both structured fields and rendered Markdown.
 * @param report - report to evaluate.
 * @param options - configured independent-source threshold and rubric pass score.
 * @returns weighted rubric score, per-criterion breakdown, pass decision, and findings.
 */
export function evaluateCitedReport(
  report: DeepResearchReport,
  options: CitedReportRubricOptions,
): CitedReportRubricResult {
  const findings: Finding[] = []
  const allSentences = report.sections.flatMap(section => section.sentences)

  // 1. Claim coverage (weight 0.20)
  let claimCoverageScore = 0
  if (allSentences.length > 0) {
    const citedCount = allSentences.filter(sentence => sentence.claimIds.length > 0).length
    claimCoverageScore = citedCount / allSentences.length
    if (citedCount < allSentences.length) {
      findings.push({
        code: 'UNCITED_SENTENCES',
        message: `${allSentences.length - citedCount} of ${allSentences.length} report sentences lack a claim id citation`,
      })
    }
  } else {
    findings.push({
      code: 'EMPTY_REPORT_SECTIONS',
      message: 'report contains no cited finding sentences',
    })
  }

  // 2. Citation support (weight 0.30)
  const citationTotal = report.citationVerification.totalChecked
  let citationSupportScore = 0
  if (citationTotal > 0) {
    const passedCitations = Math.max(0, citationTotal - report.citationVerification.rejectedCount)
    citationSupportScore = passedCitations / citationTotal
    if (report.citationVerification.rejectedCount > 0) {
      findings.push({
        code: 'UNSUPPORTED_CITATIONS',
        message: `${report.citationVerification.rejectedCount} of ${citationTotal} citations failed citation verification`,
      })
    }
  } else if (report.claims.length === 0) {
    citationSupportScore = 0
    findings.push({
      code: 'NO_CITATIONS_VERIFIED',
      message: 'no citations were checked because the report cites no claims',
    })
  }

  // 3. Independent-source verification (weight 0.25)
  let independentScore = 0
  if (report.claims.length > 0) {
    const supportedClaims = report.claims.filter(claim => claim.status === 'supported')
    const verifiedCount = report.claims.filter(claim => claim.status === 'supported' || claim.status === 'contradicted').length
    const qualifyingSupported = supportedClaims.filter(
      claim => claim.supportingOrigins.length >= options.minIndependentSources,
    ).length
    const thresholdCompliance = supportedClaims.length === 0 ? 1 : qualifyingSupported / supportedClaims.length
    const verifiedRatio = verifiedCount / report.claims.length
    independentScore = thresholdCompliance * verifiedRatio
    if (qualifyingSupported < supportedClaims.length) {
      findings.push({
        code: 'INSUFFICIENT_INDEPENDENT_SOURCES',
        message: `${supportedClaims.length - qualifyingSupported} supported claims have fewer than ${options.minIndependentSources} independent source origins`,
      })
    }
  } else {
    findings.push({
      code: 'NO_CLAIMS_RECORDED',
      message: 'no claims were recorded in the evidence ledger',
    })
  }

  // 4. Contradiction disclosure (weight 0.15)
  const contradictedClaims = report.claims.filter(
    claim => claim.status === 'contradicted'
      || (claim.supportingSourceIds.length > 0 && claim.contradictingSourceIds.length > 0),
  )
  let contradictionDisclosureScore = 1
  if (contradictedClaims.length > 0) {
    const disclosedIds = new Set(report.contradictions.map(item => item.claimId))
    const sentenceDisclosedIds = new Set(
      allSentences.filter(sentence => sentence.disclosesContradiction).flatMap(sentence => sentence.claimIds),
    )
    const hasMarkdownSection = /^##\s+Contradictions\b/m.test(report.markdown)
    let disclosedCount = 0
    for (const claim of contradictedClaims) {
      if (disclosedIds.has(claim.claimId) && sentenceDisclosedIds.has(claim.claimId) && hasMarkdownSection) {
        disclosedCount += 1
      }
    }
    contradictionDisclosureScore = disclosedCount / contradictedClaims.length
    if (disclosedCount < contradictedClaims.length) {
      findings.push({
        code: 'UNDISCLOSED_CONTRADICTION',
        message: `${contradictedClaims.length - disclosedCount} contradicted claims are not explicitly marked in the report`,
      })
    }
  }

  // 5. Structure completeness (weight 0.10)
  const checks = [
    report.query.trim().length > 0,
    report.subQuestions.length > 0,
    report.sources.length > 0,
    report.sections.length > 0 && allSentences.length > 0,
    report.markdown.includes('## Sources') && report.claims.every(claim => report.markdown.includes(claim.claimId)),
  ]
  const structureScore = checks.filter(Boolean).length / checks.length
  if (structureScore < 1) {
    findings.push({
      code: 'INCOMPLETE_REPORT_STRUCTURE',
      message: 'report is missing one or more required sections (query, sub-questions, sources, cited sections, or claim id references)',
    })
  }

  const criteria: CitedReportRubricCriterion[] = [
    {
      id: 'claim-coverage',
      weight: 0.2,
      score: Number(claimCoverageScore.toFixed(4)),
      note: `${allSentences.filter(s => s.claimIds.length > 0).length}/${allSentences.length} sentences cite a claim id`,
    },
    {
      id: 'citation-support',
      weight: 0.3,
      score: Number(citationSupportScore.toFixed(4)),
      note: `${Math.max(0, citationTotal - report.citationVerification.rejectedCount)}/${citationTotal} citations verified as supported`,
    },
    {
      id: 'independent-verification',
      weight: 0.25,
      score: Number(independentScore.toFixed(4)),
      note: `independent-source threshold is ${options.minIndependentSources}`,
    },
    {
      id: 'contradiction-disclosure',
      weight: 0.15,
      score: Number(contradictionDisclosureScore.toFixed(4)),
      note: contradictedClaims.length === 0
        ? 'no conflicting sources detected'
        : `${Math.round(contradictionDisclosureScore * contradictedClaims.length)}/${contradictedClaims.length} contradictions disclosed`,
    },
    {
      id: 'structure-completeness',
      weight: 0.1,
      score: Number(structureScore.toFixed(4)),
      note: `${checks.filter(Boolean).length}/${checks.length} required report elements present`,
    },
  ]

  const weighted = criteria.reduce((sum, criterion) => sum + criterion.weight * criterion.score, 0)
  const score = Number(weighted.toFixed(4))
  const passed = score >= options.passScore
    && report.citationVerification.status === 'supported'
    && contradictionDisclosureScore === 1

  return {
    passed,
    score,
    passScore: options.passScore,
    criteria,
    findings,
  }
}
