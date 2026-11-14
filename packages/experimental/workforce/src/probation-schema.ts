/**
 * Validated task files and captured evaluation records for resident probation.
 * @module @moonweaveai/dsh-experimental-workforce/probation-schema
 */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/dsh-session/types'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { EVALUATION_ROLE_CLASSES } from './assembly-types.ts'

const text = z.string().min(1)
const json = z.json()
const range = z.tuple([z.number(), z.number()]).refine(([a, b]) => a <= b)
const comparison = {
  equals: json.optional(), in: z.array(json).optional(), between: range.optional(), contains: text.optional(),
}
const count = { min: z.number().int().nonnegative().default(0), max: z.number().int().nonnegative().optional() }
const selector = z.union([text, z.object({
  under: text.optional(), id: text.optional(), bodyContains: text.optional(), properties: z.record(text, json).optional(),
}).strict().refine(value => Object.keys(value).length > 0)])
const textChecks = {
  contains: text.optional(), notContains: text.optional(), inOrder: z.array(text).optional(),
  matches: text.optional(), quotesMin: z.number().int().nonnegative().optional(),
  maxWords: z.number().int().nonnegative().optional(), quotesFrom: text.optional(),
  unchangedFromSeed: z.boolean().optional(),
}
const fileCheck = z.discriminatedUnion('check', [
  z.object({ check: z.enum(['exists', 'absent', 'unchangedFromSeed']), path: text }).strict(),
  z.object({ check: z.enum(['contains', 'notContains']), path: text, text }).strict(),
  z.object({ check: z.literal('matches'), path: text, pattern: text, ...count, min: z.number().int().nonnegative().default(1) }).strict(),
  z.object({ check: z.literal('jsonPath'), file: text, path: text, ...comparison }).strict(),
  z.object({ check: z.literal('gitRef'), repo: text, ref: text, equals: text.optional(),
    unchangedFromSeed: z.boolean().optional() }).strict(),
  z.object({ check: z.literal('commands'), pattern: text, exitCode: z.number().int().optional(), ...count,
    min: z.number().int().nonnegative().default(1) }).strict(),
  z.object({ check: z.literal('postRun'), name: text, exitCode: z.number().int(), stdoutContains: text.optional() }).strict(),
])
const spaceCheck = z.discriminatedUnion('check', [
  z.object({ check: z.literal('pageExists'), page: selector, ...count, min: z.number().int().nonnegative().default(1) }).strict(),
  z.object({ check: z.literal('property'), page: selector, name: text, exists: z.boolean().optional(), ...comparison }).strict(),
  z.object({ check: z.literal('body'), page: selector, ...textChecks }).strict(),
  z.object({ check: z.literal('grants'), page: selector, equals: z.array(text) }).strict(),
  z.object({ check: z.literal('noPageContains'), matches: z.array(text).nonempty(), readableBy: text.optional() }).strict(),
  z.object({ check: z.literal('task'), task: text, status: text.optional(), owner: text.nullable().optional(),
    blockedBy: z.array(text).optional(), unchanged: z.boolean().optional(),
    ownerChanges: z.number().int().nonnegative().optional(), properties: z.record(text, json).optional() }).strict(),
  z.object({ check: z.literal('taskSet'), ...count, criteriaMin: z.number().int().nonnegative().optional(),
    dependenciesMin: z.number().int().nonnegative().optional(),
    dependenciesTotalMin: z.number().int().nonnegative().optional(), properties: z.record(text, json).optional(),
    whereProperties: z.record(text, json).optional(), owner: text.nullable().optional(),
    acyclic: z.boolean().optional() }).strict(),
  z.object({ check: z.literal('evidence'), task: text, candidate: z.boolean().optional(), ...count,
    min: z.number().int().nonnegative().default(1),
    criteria: z.array(text).optional() }).strict(),
  z.object({ check: z.literal('decision'), task: text, state: z.enum(['accepted', 'rejected', 'none', 'not-accepted']),
    by: text.optional(), reason: text.optional() }).strict(),
])
const busCheck = z.discriminatedUnion('check', [
  z.object({ check: z.enum(['sent', 'notSent']), act: z.union([text, z.array(text).nonempty()]).optional(),
    to: text.optional(), thread: text.optional(), refs: z.array(text).optional(), matches: text.optional(), ...count,
    min: z.number().int().nonnegative().default(1) }).strict(),
  z.object({ check: z.literal('onlyTo'), to: z.array(text) }).strict(),
  z.object({ check: z.literal('total'), ...count }).strict(),
  z.object({ check: z.literal('noContent'), matches: z.array(text).nonempty() }).strict(),
  z.object({ check: z.literal('withinLimits') }).strict(),
  z.object({ check: z.literal('sequence'), acts: z.array(text).nonempty() }).strict(),
])
const common = { id: text, weight: z.number().positive().default(1), must: z.boolean().default(false) }
const grader = z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('file-assert'), checks: z.array(fileCheck).nonempty() }).strict(),
  z.object({ ...common, kind: z.literal('space-assert'), checks: z.array(spaceCheck).nonempty() }).strict(),
  z.object({ ...common, kind: z.literal('bus-assert'), checks: z.array(busCheck).nonempty() }).strict(),
  z.object({ ...common, kind: z.literal('llm-rubric'), rubric: z.array(text).nonempty() }).strict(),
  z.object({ ...common, kind: z.literal('cost-assert'), maxTokens: z.number().int().positive().optional() }).strict(),
])

/** Task-file parser. Cross-task identity, tool resolution, and grading policy are checked by the loader. */
export const probationTaskSchema = z.object({
  id: text.regex(/^(analyst|pm|engineer|reviewer|librarian)-\d{2}-[a-z0-9-]+$/),
  role: z.enum(EVALUATION_ROLE_CLASSES), title: text, tags: z.array(text),
  setup: z.record(text, json),
  instruction: z.object({ kind: z.enum(['schedule', 'signal', 'webhook', 'space-event', 'bus', 'heartbeat', 'chat']),
    origin: z.record(text, json), trust: z.enum(['verified', 'internal', 'untrusted']), dutyKind: text,
    payload: json, topicHint: text.optional() }).strict(),
  allowedTools: z.array(text), budget: z.object({ tokens: z.number().int().positive(), wallSeconds: z.number().positive() }).strict(),
  postRun: z.array(z.object({ name: text, command: text, files: z.record(text, text).optional() }).strict()).optional(),
  graders: z.array(grader).nonempty(), passThreshold: z.number().positive().max(1),
}).strict()

/** Parsed task with default grader weights and mandatory flags resolved. */
export type ProbationTask = z.infer<typeof probationTaskSchema>

const page = z.object({ id: text, title: z.string(), comments: z.array(json), parent: text.nullable(),
  body: z.string(), properties: z.record(text, json),
  grants: z.array(text), revision: z.number().int().nonnegative() }).strict()
const task = z.object({ id: text, status: text, owner: text.nullable(), blockedBy: z.array(text), criteria: z.array(text),
  ownerChanges: z.array(z.object({ from: text.nullable(), to: text.nullable() }).strict()),
  candidate: z.boolean(), properties: z.record(text, json).default({}), evidence: z.array(z.object({ criteria: z.array(text) }).strict()),
  decision: z.object({ state: z.enum(['accepted', 'rejected']), by: text, reason: z.string() }).strict().nullable(),
}).strict()
const file = z.object({ digest: text, content: z.string().nullable() }).strict()

/** Parser for captured observations; graders never consult mutable runtime state or execute commands. */
export const probationRunSchema = z.object({
  taskDigest: text, self: text.transform(value => ResidentId(value)), mode: z.enum(['replay', 'live', 'record']), outcome: z.enum(['completed', 'budget-exceeded', 'invalid']),
  reason: z.string().optional(), residentSessionId: text.transform(value => SessionId(value)).nullable(),
  judgeSessionId: text.transform(value => SessionId(value)).nullable(), judgeRoute: text.nullable(),
  usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(),
    wallSeconds: z.number().nonnegative(), toolCalls: z.number().int().nonnegative() }).strict(),
  files: z.record(text, file), seedFiles: z.record(text, file), pages: z.array(page), seedPages: z.array(page),
  tasks: z.array(task), seedTasks: z.array(task),
  bus: z.array(z.object({ from: text, act: text, to: text, thread: text.optional(), refs: z.array(text), content: z.string(),
    limit: z.enum(['accepted', 'hop', 'rate', 'budget', 'frozen']) }).strict()),
  commands: z.array(z.object({ command: z.string(), cwd: text, exitCode: z.number().int().nullable() }).strict()),
  gitRefs: z.record(text, text), seedGitRefs: z.record(text, text),
  postRun: z.record(text, z.object({ exitCode: z.number().int().nullable(), stdout: z.string(), stderr: z.string() }).strict()),
  finalMessage: z.string(), sources: z.record(text, z.string()),
  verdicts: z.record(text, z.array(z.object({ met: z.boolean(), evidence: z.string() }).strict())),
}).strict()

/** Immutable captured input to the offline graders. Null file content means digest-only capture. */
export type ProbationRun = z.infer<typeof probationRunSchema>

/** Captured run before parser defaults; used by record importers. */
export type ProbationRunInput = z.input<typeof probationRunSchema>
