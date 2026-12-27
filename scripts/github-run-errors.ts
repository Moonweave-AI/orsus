/**
 * Vitest reporter for GitHub Actions: names every failed test in one annotation and shows errors that belong to no test.
 *
 * GitHub keeps only ten error annotations of a step, and Vitest's own `github-actions` reporter leaves out an error
 * without a source position, for example a worker that stopped or lost its connection. The run then fails without a
 * visible reason, because reading the log needs a sign-in.
 */
import type { Reporter, SerializedError, TestModule } from 'vitest/node'

/** GitHub cuts longer annotation messages off. */
const MESSAGE_CHARS = 4000

const escape = (text: string): string => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')

const annotation = (title: string, message: string): string =>
  `::error title=${escape(title).replaceAll(':', '%3A').replaceAll(',', '%2C')}::${escape(message.slice(0, MESSAGE_CHARS))}`

/** An error, the test it interrupted, and the errors that led to it: a stopped worker is named only in the cause. */
const describe = (error: SerializedError): string => {
  const where = [error['VITEST_TEST_PATH'], error['VITEST_TEST_NAME']].filter(value => typeof value === 'string')
  return [
    `${error.name ?? 'Error'}: ${error.message}`,
    ...where.length === 0 ? [] : [`while running ${where.join(' > ')}`],
    ...(error.stack ?? '').split('\n').filter(line => line.trimStart().startsWith('at ')).slice(0, 8),
    ...error.cause === undefined ? [] : [`caused by ${describe(error.cause)}`],
  ].join('\n')
}

/**
 * Write the annotations of one finished run.
 * @param modules - test files of the run.
 * @param unhandled - errors that no test caught.
 * @returns workflow commands, one per line of output; none for a run without failures. Files that never finished are
 *   named too, since the error of a stopped worker does not say which file it ran.
 */
export function runErrorAnnotations(
  modules: readonly Pick<TestModule, 'relativeModuleId' | 'children' | 'errors' | 'state'>[],
  unhandled: readonly SerializedError[],
): readonly string[] {
  const failed = modules.flatMap(module => [
    ...[...module.children.allTests('failed')].map(test => `${module.relativeModuleId} > ${test.fullName}`),
    ...module.errors().map(error => `${module.relativeModuleId}: ${error.message.split('\n')[0] ?? ''}`),
  ])
  const unfinished = modules.filter(module => ['queued', 'pending'].includes(module.state()))
  return [
    ...failed.length === 0 ? [] : [annotation(`Failed tests (${String(failed.length)})`, failed.join('\n'))],
    ...unhandled.map(error => annotation('Error outside a test', describe(error))),
    ...unfinished.length === 0
      ? []
      : [annotation(`Files without a result (${String(unfinished.length)})`, unfinished.map(module => module.relativeModuleId).join('\n'))],
  ]
}

/** Prints {@link runErrorAnnotations} when the run ends. */
export class GithubRunErrors implements Reporter {
  onTestRunEnd(modules: readonly TestModule[], unhandled: readonly SerializedError[]): void {
    for (const line of runErrorAnnotations(modules, unhandled)) process.stdout.write(`\n${line}\n`)
  }
}
