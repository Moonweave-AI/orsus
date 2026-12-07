/** The resident package keeps the knowledge-assistant charter and does not answer questions. */
import { describe, expect, it } from 'vitest'
import * as residentEntry from '@moonweaveai/cantilune-experimental-resident'
import { knowledgeAssistantCharter } from '../src/templates/knowledge.ts'

describe('knowledge assistant charter', () => {
  it('is not a question service', () => {
    expect(residentEntry).not.toHaveProperty('createKnowledgeQuestionPlugin')
    expect(residentEntry).not.toHaveProperty('KnowledgeQuestionProvider')
    expect(residentEntry).not.toHaveProperty('KnowledgeConfig')
    expect(residentEntry).not.toHaveProperty('KnowledgeQuestionError')
    expect(residentEntry).not.toHaveProperty('knowledgeQuestions')
  })

  it('composes fresh read-only scopes and L0/L1 autonomy', () => {
    const input = {
      presetId: 'default', personaPage: { spaceId: 's', pageId: 'p' },
      pages: [{ kind: 'space-page' as const, id: 'readable' }],
    }
    const draft = knowledgeAssistantCharter(input)
    expect(draft.role?.title).toBe('knowledge-assistant')
    expect(draft.scopes).toEqual([{ scope: input.pages[0], access: 'read' }])
    expect(Object.values(draft.autonomy).every(level => level === 0 || level === 1)).toBe(true)
    input.pages[0]!.id = 'changed'
    expect(draft.scopes[0]!.scope.id).toBe('readable')
  })
})
