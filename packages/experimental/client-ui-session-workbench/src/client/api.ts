/**
 * Document-relative HTTP fetch helpers for the Session workbench Client views.
 * Every route constant strips its leading slash directly via `.slice(1)` to satisfy `verify-client-route-resolution`.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench/client/api
 */

import {
  WORKBENCH_ENVIRONMENT_LIST_PATH,
  WORKBENCH_ENVIRONMENT_PATH,
  WORKBENCH_ENVIRONMENT_READ_PATH,
  WORKBENCH_FILE_PATH,
  WORKBENCH_GIT_ACT_PATH,
  WORKBENCH_GIT_DIFF_PATH,
  WORKBENCH_GIT_STATUS_PATH,
} from '../paths.ts'
import type {
  WorkbenchEnvironmentListResponse,
  WorkbenchEnvironmentReadResponse,
  WorkbenchEnvironmentResponse,
  WorkbenchFileRequest,
  WorkbenchFileResponse,
  WorkbenchGitActRequest,
  WorkbenchGitActResponse,
  WorkbenchGitDiffResponse,
  WorkbenchGitStatusResponse,
} from '../types.ts'

/** Minimal Fetch signature injectable by unit tests. */
export type WorkbenchFetch = (input: string, init?: RequestInit) => Promise<Response>

/**
 * Fetch Git repository status and numstat counts for a Session workspace.
 * @param sessionId - active Session id.
 * @param signal - optional cancellation signal.
 * @param fetcher - HTTP carrier; defaults to browser `fetch`.
 * @returns parsed status payload.
 */
export async function fetchGitStatus(
  sessionId: string,
  signal?: AbortSignal,
  fetcher: WorkbenchFetch = (input, init) => fetch(input, init),
): Promise<WorkbenchGitStatusResponse> {
  const params = new URLSearchParams({ sessionId })
  const response = await fetcher(`${WORKBENCH_GIT_STATUS_PATH.slice(1)}?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  })
  return (await response.json()) as WorkbenchGitStatusResponse
}

/**
 * Fetch structured and raw Git diff for one file in a Session workspace.
 * @param sessionId - active Session id.
 * @param path - workspace-relative file path.
 * @param staged - whether to inspect staged index changes (`--cached`).
 * @param signal - optional cancellation signal.
 * @param fetcher - HTTP carrier; defaults to browser `fetch`.
 * @returns parsed diff payload.
 */
export async function fetchGitDiff(
  sessionId: string,
  path: string,
  staged: boolean,
  signal?: AbortSignal,
  fetcher: WorkbenchFetch = (input, init) => fetch(input, init),
): Promise<WorkbenchGitDiffResponse> {
  const params = new URLSearchParams({
    sessionId,
    path,
    staged: staged ? '1' : '0',
  })
  const response = await fetcher(`${WORKBENCH_GIT_DIFF_PATH.slice(1)}?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  })
  return (await response.json()) as WorkbenchGitDiffResponse
}

/**
 * Execute a Git stage, unstage, or discard action in a Session workspace.
 * @param request - session, action, and optional path.
 * @param signal - optional cancellation signal.
 * @param fetcher - HTTP carrier; defaults to browser `fetch`.
 * @returns parsed action acknowledgement.
 */
export async function postGitAction(
  request: WorkbenchGitActRequest,
  signal?: AbortSignal,
  fetcher: WorkbenchFetch = (input, init) => fetch(input, init),
): Promise<WorkbenchGitActResponse> {
  const response = await fetcher(WORKBENCH_GIT_ACT_PATH.slice(1), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(request),
    ...(signal === undefined ? {} : { signal }),
  })
  return (await response.json()) as WorkbenchGitActResponse
}

/**
 * Execute a confined workspace file write, create, mkdir, or delete operation.
 * @param request - session, op, path, and optional UTF-8 content.
 * @param signal - optional cancellation signal.
 * @param fetcher - HTTP carrier; defaults to browser `fetch`.
 * @returns parsed file mutation acknowledgement.
 */
export async function postWorkbenchFile(
  request: WorkbenchFileRequest,
  signal?: AbortSignal,
  fetcher: WorkbenchFetch = (input, init) => fetch(input, init),
): Promise<WorkbenchFileResponse> {
  const response = await fetcher(WORKBENCH_FILE_PATH.slice(1), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(request),
    ...(signal === undefined ? {} : { signal }),
  })
  return (await response.json()) as WorkbenchFileResponse
}

async function getJson<T>(
  route: string,
  params: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
  fetcher: WorkbenchFetch,
): Promise<T> {
  const response = await fetcher(`${route}?${new URLSearchParams(params).toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  })
  return (await response.json()) as T
}

/**
 * Ask which environment a Session's Agent is bound to.
 * @param sessionId - active Session id.
 * @param signal - optional cancellation signal.
 * @param fetcher - HTTP carrier; defaults to browser `fetch`.
 * @returns the bound environment facts, `environment: null` for the Host world, or a refusal.
 */
export function fetchEnvironment(
  sessionId: string,
  signal?: AbortSignal,
  fetcher: WorkbenchFetch = (input, init) => fetch(input, init),
): Promise<WorkbenchEnvironmentResponse> {
  return getJson(WORKBENCH_ENVIRONMENT_PATH.slice(1), { sessionId }, signal, fetcher)
}

/**
 * List a directory inside the bound environment's workspace.
 * @param sessionId - active Session id.
 * @param path - workspace-relative directory, `.` for the root.
 * @param signal - optional cancellation signal.
 * @param fetcher - HTTP carrier; defaults to browser `fetch`.
 * @returns the directory children or a refusal.
 */
export function fetchEnvironmentList(
  sessionId: string,
  path: string,
  signal?: AbortSignal,
  fetcher: WorkbenchFetch = (input, init) => fetch(input, init),
): Promise<WorkbenchEnvironmentListResponse> {
  return getJson(WORKBENCH_ENVIRONMENT_LIST_PATH.slice(1), { sessionId, path }, signal, fetcher)
}

/**
 * Read a UTF-8 file inside the bound environment's workspace.
 * @param sessionId - active Session id.
 * @param path - workspace-relative file path.
 * @param signal - optional cancellation signal.
 * @param fetcher - HTTP carrier; defaults to browser `fetch`.
 * @returns the file text or a refusal.
 */
export function fetchEnvironmentRead(
  sessionId: string,
  path: string,
  signal?: AbortSignal,
  fetcher: WorkbenchFetch = (input, init) => fetch(input, init),
): Promise<WorkbenchEnvironmentReadResponse> {
  return getJson(WORKBENCH_ENVIRONMENT_READ_PATH.slice(1), { sessionId, path }, signal, fetcher)
}
