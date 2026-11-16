// @vitest-environment jsdom
/** The Projects and tasks sidebar glyph. */
import { afterEach, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import { WorkIcon } from '../src/client/SpaceWorkIcon.tsx'

afterEach(cleanup)

it('draws the folder glyph at the size the sidebar asks for', () => {
  const { container } = render(<WorkIcon {...{ size: 18 } as PropsRuntime<'sidebar.panellist'>} />)
  expect(container.querySelector('svg')?.getAttribute('width')).toBe('18')
})
