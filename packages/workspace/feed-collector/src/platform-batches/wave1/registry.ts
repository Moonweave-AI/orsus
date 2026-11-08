/** Combine wave 1 public feed groups. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import { publicRoutes as a01Routes, inputSources as a01Inputs } from './a01.ts'
import { publicRoutes as a02Routes, inputSources as a02Inputs } from './a02.ts'
import { publicRoutes as a03Routes, inputSources as a03Inputs } from './a03.ts'
import { publicRoutes as a04Routes, inputSources as a04Inputs } from './a04.ts'
import { publicRoutes as a05Routes, inputSources as a05Inputs } from './a05.ts'
import { publicRoutes as a06Routes, inputSources as a06Inputs } from './a06.ts'
import { publicRoutes as a07Routes, inputSources as a07Inputs } from './a07.ts'
import { publicRoutes as a08Routes, inputSources as a08Inputs } from './a08.ts'
import { publicRoutes as a09Routes, inputSources as a09Inputs } from './a09.ts'
import { publicRoutes as a10Routes, inputSources as a10Inputs } from './a10.ts'
import { publicRoutes as a11Routes, inputSources as a11Inputs } from './a11.ts'
import { publicRoutes as a12Routes, inputSources as a12Inputs } from './a12.ts'
import { publicRoutes as a13Routes, inputSources as a13Inputs } from './a13.ts'
import { publicRoutes as a14Routes, inputSources as a14Inputs } from './a14.ts'
import { publicRoutes as a15Routes, inputSources as a15Inputs } from './a15.ts'
import { publicRoutes as a16Routes, inputSources as a16Inputs } from './a16.ts'
import { publicRoutes as a17Routes, inputSources as a17Inputs } from './a17.ts'
import { publicRoutes as a18Routes, inputSources as a18Inputs } from './a18.ts'
import { publicRoutes as a19Routes, inputSources as a19Inputs } from './a19.ts'
import { publicRoutes as a20Routes, inputSources as a20Inputs } from './a20.ts'

/** Fixed public endpoints added by wave 1. */
export const wave1Routes: readonly FeedRoute[] = [
  ...a01Routes, ...a02Routes, ...a03Routes, ...a04Routes, ...a05Routes, ...a06Routes, ...a07Routes, ...a08Routes,
  ...a09Routes, ...a10Routes, ...a11Routes, ...a12Routes, ...a13Routes, ...a14Routes, ...a15Routes, ...a16Routes,
  ...a17Routes, ...a18Routes, ...a19Routes, ...a20Routes,
]

/** Resource-selected endpoints added by wave 1. */
export const wave1Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ...a01Inputs, ...a02Inputs, ...a03Inputs, ...a04Inputs, ...a05Inputs, ...a06Inputs, ...a07Inputs, ...a08Inputs,
  ...a09Inputs, ...a10Inputs, ...a11Inputs, ...a12Inputs, ...a13Inputs, ...a14Inputs, ...a15Inputs, ...a16Inputs,
  ...a17Inputs, ...a18Inputs, ...a19Inputs, ...a20Inputs,
])
