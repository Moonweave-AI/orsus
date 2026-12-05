/**
 * Evaluation suite of the life pack, loaded by bench from `eval/manifest.json`; list this module in the bench
 * `suites` configuration.
 * @module @moonweaveai/dsh-experimental-pack-life/suite
 */

import { exactAnswerGrade, loadPackSuite } from '@moonweaveai/dsh-experimental-bench'

/** The pack suite: tasks and thresholds from `eval/`, graded by exact answer until the pack adds its own grader. */
export default await loadPackSuite({ manifest: new URL('../eval/manifest.json', import.meta.url), grade: exactAnswerGrade })
