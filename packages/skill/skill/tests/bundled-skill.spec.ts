import { describe, expect, it } from 'vitest'
import { bundledSkillFromText } from '../src/index.ts'

describe('bundledSkillFromText', () => {
  it('reads one-line front matter fields and the trimmed body as a bundled registration', () => {
    expect(bundledSkillFromText('---\nname: demo-skill\ndescription:  Does a thing. \nlicense: MIT\n---\n\n# Demo\nBody.\n')).toEqual({
      name: 'demo-skill',
      description: 'Does a thing.',
      content: '# Demo\nBody.',
      source: 'bundled',
      invocation: { modelInvocable: true, userInvocable: true },
    })
  })

  it('accepts CRLF line endings and keeps them inside the body', () => {
    expect(bundledSkillFromText('---\r\nname: crlf\r\ndescription: Windows checkout.\r\n---\r\nLine one\r\nLine two\r\n'))
      .toMatchObject({ name: 'crlf', description: 'Windows checkout.', content: 'Line one\r\nLine two' })
  })

  it('returns empty values for the caller to judge', () => {
    expect(bundledSkillFromText('---\nname: empty-body\ndescription: x\n---\n   \n')).toMatchObject({ content: '' })
    expect(bundledSkillFromText('---\ndescription: x\nname:  \n---\nbody\n')).toMatchObject({ name: '' })
  })

  it('returns undefined without a front matter block, a name, or a description', () => {
    expect(bundledSkillFromText('# No front matter\n')).toBeUndefined()
    expect(bundledSkillFromText('---\ndescription: x\n---\nbody\n')).toBeUndefined()
    expect(bundledSkillFromText('---\nname: x\n---\nbody\n')).toBeUndefined()
  })
})
