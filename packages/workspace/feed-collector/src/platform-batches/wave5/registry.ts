/** Compose wave 5 readers. Each batch owns its own module. */
import type { FeedRoute } from '../../routes.ts'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { RegisteredNativeFeedDetailRoute, RegisteredNativeFeedSearchRoute } from '../../public-api.ts'
import { wave5E01DetailRoutes, wave5E01Inputs, wave5E01Routes, wave5E01SearchRoutes } from './e01.ts'
import { wave5E02DetailRoutes, wave5E02Inputs, wave5E02Routes, wave5E02SearchRoutes } from './e02.ts'
import { wave5E03DetailRoutes, wave5E03Inputs, wave5E03Routes, wave5E03SearchRoutes } from './e03.ts'
import { wave5E04DetailRoutes, wave5E04Inputs, wave5E04Routes, wave5E04SearchRoutes } from './e04.ts'
import { wave5E05DetailRoutes, wave5E05Inputs, wave5E05Routes, wave5E05SearchRoutes } from './e05.ts'
import { wave5E06DetailRoutes, wave5E06Inputs, wave5E06Routes, wave5E06SearchRoutes } from './e06.ts'

/** Fixed provider feeds added in wave 5. */
export const wave5Routes: readonly FeedRoute[] = [
  ...wave5E01Routes, ...wave5E02Routes, ...wave5E03Routes, ...wave5E04Routes, ...wave5E05Routes, ...wave5E06Routes,
]

/** Resource readers added in wave 5. */
export const wave5Inputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ...wave5E01Inputs, ...wave5E02Inputs, ...wave5E03Inputs, ...wave5E04Inputs, ...wave5E05Inputs, ...wave5E06Inputs,
]

/** Provider-native search added in wave 5. */
export const wave5SearchRoutes: readonly RegisteredNativeFeedSearchRoute[] = [
  ...wave5E01SearchRoutes, ...wave5E02SearchRoutes, ...wave5E03SearchRoutes, ...wave5E04SearchRoutes,
  ...wave5E05SearchRoutes, ...wave5E06SearchRoutes,
]

/** Provider-native item reads added in wave 5. */
export const wave5DetailRoutes: readonly RegisteredNativeFeedDetailRoute[] = [
  ...wave5E01DetailRoutes, ...wave5E02DetailRoutes, ...wave5E03DetailRoutes, ...wave5E04DetailRoutes,
  ...wave5E05DetailRoutes, ...wave5E06DetailRoutes,
]
