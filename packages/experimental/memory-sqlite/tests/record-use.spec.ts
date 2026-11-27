/** Whether a recall changes stored facts. */

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { alice, inspect, mount, tempHome, write } from './support.ts'

describe('recall use records', () => {
  it('leaves stored facts unchanged when the caller asks not to record the use', async () => {
    const dshHome = await tempHome()
    const path = join(dshHome, 'memory.sqlite')
    const { memory } = await mount({ path })
    await memory.remember(write('staging deploys happen on tuesday'))
    const stored = () => {
      using db = inspect(path)
      return db.prepare('SELECT * FROM facts').all()
    }
    const before = stored()
    expect(await memory.recall({ resident: alice, text: 'staging deploys', limit: 5, recordUse: false })).toHaveLength(1)
    expect(stored()).toEqual(before)
    await memory.recall({ resident: alice, text: 'staging deploys', limit: 5 })
    expect(stored()).not.toEqual(before)
  })
})
