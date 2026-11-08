/** Combine wave 2 desktop feed groups. */
import type { OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { feeds as b01Feeds } from './b01.ts'
import { feeds as b02Feeds } from './b02.ts'
import { feeds as b03Feeds } from './b03.ts'
import { feeds as b04Feeds } from './b04.ts'
import { feeds as b05Feeds } from './b05.ts'
import { feeds as b06Feeds } from './b06.ts'
import { feeds as b07Feeds } from './b07.ts'
import { feeds as b08Feeds } from './b08.ts'
import { feeds as b09Feeds } from './b09.ts'
import { feeds as b10Feeds } from './b10.ts'
import { feeds as b11Feeds } from './b11.ts'
import { feeds as b12Feeds } from './b12.ts'
import { feeds as b13Feeds } from './b13.ts'
import { feeds as b14Feeds } from './b14.ts'
import { feeds as b15Feeds } from './b15.ts'
import { feeds as b16Feeds } from './b16.ts'
import { feeds as b17Feeds } from './b17.ts'
import { feeds as b18Feeds } from './b18.ts'
import { feeds as b19Feeds } from './b19.ts'
import { feeds as b20Feeds } from './b20.ts'

/** Session-backed flows added by wave 2. */
export const wave2Feeds: readonly OpenCliFeedDescriptor[] = [
  ...b01Feeds,
  ...b02Feeds,
  ...b03Feeds,
  ...b04Feeds,
  ...b05Feeds,
  ...b06Feeds,
  ...b07Feeds,
  ...b08Feeds,
  ...b09Feeds,
  ...b10Feeds,
  ...b11Feeds,
  ...b12Feeds,
  ...b13Feeds,
  ...b14Feeds,
  ...b15Feeds,
  ...b16Feeds,
  ...b17Feeds,
  ...b18Feeds,
  ...b19Feeds,
  ...b20Feeds,
]
