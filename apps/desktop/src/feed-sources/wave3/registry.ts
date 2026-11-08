/** Combine wave 3 desktop feed groups. */
import type { OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { feeds as c01Feeds } from './c01.ts'
import { feeds as c02Feeds } from './c02.ts'
import { feeds as c03Feeds } from './c03.ts'
import { feeds as c04Feeds } from './c04.ts'
import { feeds as c05Feeds } from './c05.ts'
import { feeds as c06Feeds } from './c06.ts'
import { feeds as c07Feeds } from './c07.ts'
import { feeds as c08Feeds } from './c08.ts'
import { feeds as c09Feeds } from './c09.ts'
import { feeds as c10Feeds } from './c10.ts'
import { feeds as c11Feeds } from './c11.ts'
import { feeds as c12Feeds } from './c12.ts'
import { feeds as c13Feeds } from './c13.ts'
import { feeds as c14Feeds } from './c14.ts'
import { feeds as c15Feeds } from './c15.ts'
import { feeds as c16Feeds } from './c16.ts'
import { feeds as c17Feeds } from './c17.ts'
import { feeds as c18Feeds } from './c18.ts'
import { feeds as c19Feeds } from './c19.ts'
import { feeds as c20Feeds } from './c20.ts'

/** Session-backed flows added by wave 3. */
export const wave3Feeds: readonly OpenCliFeedDescriptor[] = [
  ...c01Feeds,
  ...c02Feeds,
  ...c03Feeds,
  ...c04Feeds,
  ...c05Feeds,
  ...c06Feeds,
  ...c07Feeds,
  ...c08Feeds,
  ...c09Feeds,
  ...c10Feeds,
  ...c11Feeds,
  ...c12Feeds,
  ...c13Feeds,
  ...c14Feeds,
  ...c15Feeds,
  ...c16Feeds,
  ...c17Feeds,
  ...c18Feeds,
  ...c19Feeds,
  ...c20Feeds,
]
