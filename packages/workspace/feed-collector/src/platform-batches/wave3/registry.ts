/** Combine wave 3 public feed groups. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import { publicRoutes as c01Routes, inputSources as c01Inputs } from './c01.ts'
import { publicRoutes as c02Routes, inputSources as c02Inputs } from './c02.ts'
import { publicRoutes as c03Routes, inputSources as c03Inputs } from './c03.ts'
import { publicRoutes as c04Routes, inputSources as c04Inputs } from './c04.ts'
import { publicRoutes as c05Routes, inputSources as c05Inputs } from './c05.ts'
import { publicRoutes as c06Routes, inputSources as c06Inputs } from './c06.ts'
import { publicRoutes as c07Routes, inputSources as c07Inputs } from './c07.ts'
import { publicRoutes as c08Routes, inputSources as c08Inputs } from './c08.ts'
import { publicRoutes as c09Routes, inputSources as c09Inputs } from './c09.ts'
import { publicRoutes as c10Routes, inputSources as c10Inputs } from './c10.ts'
import { publicRoutes as c11Routes, inputSources as c11Inputs } from './c11.ts'
import { publicRoutes as c12Routes, inputSources as c12Inputs } from './c12.ts'
import { publicRoutes as c13Routes, inputSources as c13Inputs } from './c13.ts'
import { publicRoutes as c14Routes, inputSources as c14Inputs } from './c14.ts'
import { publicRoutes as c15Routes, inputSources as c15Inputs } from './c15.ts'
import { publicRoutes as c16Routes, inputSources as c16Inputs } from './c16.ts'
import { publicRoutes as c17Routes, inputSources as c17Inputs } from './c17.ts'
import { publicRoutes as c18Routes, inputSources as c18Inputs } from './c18.ts'
import { publicRoutes as c19Routes, inputSources as c19Inputs } from './c19.ts'
import { publicRoutes as c20Routes, inputSources as c20Inputs } from './c20.ts'

/** Fixed public endpoints added by wave 3. */
export const wave3Routes: readonly FeedRoute[] = [
  ...c01Routes, ...c02Routes, ...c03Routes, ...c04Routes, ...c05Routes, ...c06Routes, ...c07Routes, ...c08Routes,
  ...c09Routes, ...c10Routes, ...c11Routes, ...c12Routes, ...c13Routes, ...c14Routes, ...c15Routes, ...c16Routes,
  ...c17Routes, ...c18Routes, ...c19Routes, ...c20Routes,
]

/** Resource-selected endpoints added by wave 3. */
export const wave3Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ...c01Inputs, ...c02Inputs, ...c03Inputs, ...c04Inputs, ...c05Inputs, ...c06Inputs, ...c07Inputs, ...c08Inputs,
  ...c09Inputs, ...c10Inputs, ...c11Inputs, ...c12Inputs, ...c13Inputs, ...c14Inputs, ...c15Inputs, ...c16Inputs,
  ...c17Inputs, ...c18Inputs, ...c19Inputs, ...c20Inputs,
])
