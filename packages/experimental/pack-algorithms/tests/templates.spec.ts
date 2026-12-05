import { describe, expect, it } from 'vitest'
import {
  ALGORITHMS_DUTY_TEMPLATES,
  ALGORITHMS_ROLE_TEMPLATES,
  ALGORITHM_DUTY_IDS,
  ALGORITHM_ROLE_IDS,
  AlgorithmsPackError,
  validateAlgorithmDutyTemplate,
  validateAlgorithmRoleTemplate,
} from '../src/index.ts'

describe('algorithms pack role and duty templates', () => {
  it('exports validated role and duty templates covering algorithm engineering, optimization, and combinatorial modeling', () => {
    expect(ALGORITHMS_ROLE_TEMPLATES.map(r => r.id)).toEqual([...ALGORITHM_ROLE_IDS])
    expect(ALGORITHMS_DUTY_TEMPLATES.map(d => d.id)).toEqual([...ALGORITHM_DUTY_IDS])

    const roleIds = new Set(ALGORITHMS_ROLE_TEMPLATES.map(r => r.id))
    const dutyIds = new Set(ALGORITHMS_DUTY_TEMPLATES.map(d => d.id))

    for (const role of ALGORITHMS_ROLE_TEMPLATES) {
      for (const dutyId of role.duties) {
        expect(dutyIds.has(dutyId)).toBe(true)
      }
    }
    for (const duty of ALGORITHMS_DUTY_TEMPLATES) {
      expect(roleIds.has(duty.defaultRole)).toBe(true)
    }
  })

  it('rejects malformed role or duty templates loudly', () => {
    const firstRole = ALGORITHMS_ROLE_TEMPLATES[0]
    const firstDuty = ALGORITHMS_DUTY_TEMPLATES[0]
    expect(firstRole).toBeDefined()
    expect(firstDuty).toBeDefined()
    if (firstRole === undefined || firstDuty === undefined) return

    expect(() => validateAlgorithmRoleTemplate({ ...firstRole, id: 'Bad_Id' })).toThrow(AlgorithmsPackError)
    expect(() => validateAlgorithmRoleTemplate({ ...firstRole, invariants: [] })).toThrow(AlgorithmsPackError)
    expect(() => validateAlgorithmDutyTemplate({ ...firstDuty, procedure: '   ' })).toThrow(AlgorithmsPackError)
    expect(() => validateAlgorithmDutyTemplate({ ...firstDuty, acceptanceCriteria: [] })).toThrow(AlgorithmsPackError)
  })
})
