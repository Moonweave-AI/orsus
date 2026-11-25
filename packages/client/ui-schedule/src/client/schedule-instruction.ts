/** Encode an optional run-time condition in the reminder's existing instruction. */
const CONDITION_START = 'Only carry out the following task if this condition holds: '
const TASK_START = '\n\nTask:\n'

/**
 * Keep the condition in the instruction the linked assistant actually receives.
 * @param condition - optional criterion written by the user.
 * @param task - action the user wants the assistant to perform when it holds.
 * @returns the reminder instruction.
 */
export function composeScheduleInstruction(condition: string, task: string): string {
  return condition.trim() === '' ? task : `${CONDITION_START}${condition}${TASK_START}${task}`
}

/**
 * Recover fields produced by the form and treat other instructions as plain text.
 * @param instruction - staged or persisted reminder text.
 * @returns the displayed condition and task body.
 */
export function scheduleInstructionFields(instruction: string): { condition: string; task: string } {
  if (instruction.startsWith(CONDITION_START)) {
    const boundary = instruction.indexOf(TASK_START, CONDITION_START.length)
    if (boundary > CONDITION_START.length) {
      const condition = instruction.slice(CONDITION_START.length, boundary)
      if (!condition.includes('\n')) return { condition, task: instruction.slice(boundary + TASK_START.length) }
    }
  }
  return { condition: '', task: instruction }
}
