/** Combine wave 2 public feed groups. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import { publicRoutes as b01Routes, inputSources as b01Inputs } from './b01.ts'
import { publicRoutes as b02Routes, inputSources as b02Inputs } from './b02.ts'
import { publicRoutes as b03Routes, inputSources as b03Inputs } from './b03.ts'
import { publicRoutes as b04Routes, inputSources as b04Inputs } from './b04.ts'
import { publicRoutes as b05Routes, inputSources as b05Inputs } from './b05.ts'
import { publicRoutes as b06Routes, inputSources as b06Inputs } from './b06.ts'
import { publicRoutes as b07Routes, inputSources as b07Inputs } from './b07.ts'
import { publicRoutes as b08Routes, inputSources as b08Inputs } from './b08.ts'
import { publicRoutes as b09Routes, inputSources as b09Inputs } from './b09.ts'
import { publicRoutes as b10Routes, inputSources as b10Inputs } from './b10.ts'
import { publicRoutes as b11Routes, inputSources as b11Inputs } from './b11.ts'
import { publicRoutes as b12Routes, inputSources as b12Inputs } from './b12.ts'
import { publicRoutes as b13Routes, inputSources as b13Inputs } from './b13.ts'
import { publicRoutes as b14Routes, inputSources as b14Inputs } from './b14.ts'
import { publicRoutes as b15Routes, inputSources as b15Inputs } from './b15.ts'
import { publicRoutes as b16Routes, inputSources as b16Inputs } from './b16.ts'
import { publicRoutes as b17Routes, inputSources as b17Inputs } from './b17.ts'
import { publicRoutes as b18Routes, inputSources as b18Inputs } from './b18.ts'
import { publicRoutes as b19Routes, inputSources as b19Inputs } from './b19.ts'
import { publicRoutes as b20Routes, inputSources as b20Inputs } from './b20.ts'

/** Fixed public endpoints added by wave 2. */
export const wave2Routes: readonly FeedRoute[] = [
  ...b01Routes, ...b02Routes, ...b03Routes, ...b04Routes, ...b05Routes, ...b06Routes, ...b07Routes, ...b08Routes,
  ...b09Routes, ...b10Routes, ...b11Routes, ...b12Routes, ...b13Routes, ...b14Routes, ...b15Routes, ...b16Routes,
  ...b17Routes, ...b18Routes, ...b19Routes, ...b20Routes,
]

/** Resource-selected endpoints added by wave 2. */
export const wave2Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ...b01Inputs, ...b02Inputs, ...b03Inputs, ...b04Inputs, ...b05Inputs, ...b06Inputs, ...b07Inputs, ...b08Inputs,
  ...b09Inputs, ...b10Inputs, ...b11Inputs, ...b12Inputs, ...b13Inputs, ...b14Inputs, ...b15Inputs, ...b16Inputs,
  ...b17Inputs, ...b18Inputs, ...b19Inputs, ...b20Inputs,
])
