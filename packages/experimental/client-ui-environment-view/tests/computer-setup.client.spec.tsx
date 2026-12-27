// @vitest-environment jsdom
/** A failed setup of the agent computers' engine, explained in the person's language with what was read. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { ComputerSetup } from '../src/client/DeskOptions.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { ContainerRuntimeReadiness } from '../src/types.ts'

afterEach(cleanup)

const runtime: ContainerRuntimeReadiness = {
  available: false, canProvisionLocalContainer: false, platform: 'windows', message: '', installOptions: [],
  hasAlternativeIsolatedProvider: false, otherProviders: [], defaultSizePreset: 'medium',
  setup: { stage: 'install-engine', failed: true, problem: 'proxy-unreachable', detail: 'eth0: 172.31.183.214/20' },
}

it.each([en, zh])('says why the setup stopped, what to do and what was read', (dictionary) => {
  const view = render(<ComputerSetup runtime={runtime} busy={false} onLifecycle={() => {}} t={makeTranslate(dictionary)} />)
  const problem = view.container.querySelector('[data-setup-problem="proxy-unreachable"]')
  expect(problem?.textContent).toContain(dictionary['setup.problem.proxy-unreachable'])
  expect(problem?.textContent).toContain('eth0: 172.31.183.214/20')
})
