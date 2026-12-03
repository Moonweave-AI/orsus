/**
 * Document-relative HTTP fetch helpers for the Session workbench Client views.
 * Every route constant strips its leading slash directly via `.slice(1)` to satisfy `verify-client-route-resolution`.
 * @module @moonweaveai/dsh-experimental-client-ui-session-workbench/client/api
 */

import {
  WORKBENCH_FILE_PATH,
  WORKBENCH_GIT_ACT_PATH,
  WORKBENCH_GIT_DIFF_PATH,
  WORKBENCH_GIT_STATUS_PATH,
} from '../paths.ts'
import type {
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
