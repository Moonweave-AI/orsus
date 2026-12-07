import type { Context } from '@moonweaveai/cordis'
import '@moonweaveai/cantilune-user-questions'

/** Snapshot-only answering UI standing in for the live root Session's client. */
export const name = 'child-question-answerer'

/** User-interaction service required by the answerer. */
export const inject = ['userQuestions']

/** Register an answerer that answers every asked question with the free-text reply `Yes`. */
export function apply(ctx: Context): void {
  ctx.on('user-questions/request', async request => ({
    answers: request.questions.map(question => ({ id: question.id, selected: [], custom: 'Yes' })),
  }))
}
