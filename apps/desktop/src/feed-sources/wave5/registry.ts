/** Compose wave 5 desktop session readers. */
import type { OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { wave5E01Feeds } from './e01.ts'
import { wave5E02Feeds } from './e02.ts'
import { wave5E03Feeds } from './e03.ts'
import { wave5E04Feeds } from './e04.ts'
import { wave5E05Feeds } from './e05.ts'
import { wave5E06Feeds } from './e06.ts'

/** Desktop readers added in wave 5. */
export const wave5Feeds: readonly OpenCliFeedDescriptor[] = [
  ...wave5E01Feeds, ...wave5E02Feeds, ...wave5E03Feeds, ...wave5E04Feeds, ...wave5E05Feeds, ...wave5E06Feeds,
]
