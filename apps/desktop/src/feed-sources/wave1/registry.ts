/** Combine wave 1 desktop feed groups. */
import type { OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { feeds as a01Feeds } from './a01.ts'
import { feeds as a02Feeds } from './a02.ts'
import { feeds as a04Feeds } from './a04.ts'
import { feeds as a05Feeds } from './a05.ts'
import { feeds as a06Feeds } from './a06.ts'
import { feeds as a07Feeds } from './a07.ts'
import { feeds as a08Feeds } from './a08.ts'
import { feeds as a09Feeds } from './a09.ts'
import { feeds as a10Feeds } from './a10.ts'
import { feeds as a11Feeds } from './a11.ts'
import { feeds as a12Feeds } from './a12.ts'
import { feeds as a13Feeds } from './a13.ts'
import { feeds as a14Feeds } from './a14.ts'
import { feeds as a15Feeds } from './a15.ts'
import { feeds as a16Feeds } from './a16.ts'
import { feeds as a17Feeds } from './a17.ts'
import { feeds as a18Feeds } from './a18.ts'
import { feeds as a19Feeds } from './a19.ts'
import { feeds as a20Feeds } from './a20.ts'

/** Session-backed flows added by wave 1. */
export const wave1Feeds: readonly OpenCliFeedDescriptor[] = [
  ...a01Feeds,
  ...a02Feeds,
  ...a04Feeds,
  ...a05Feeds,
  ...a06Feeds,
  ...a07Feeds,
  ...a08Feeds,
  ...a09Feeds,
  ...a10Feeds,
  ...a11Feeds,
  ...a12Feeds,
  ...a13Feeds,
  ...a14Feeds,
  ...a15Feeds,
  ...a16Feeds,
  ...a17Feeds,
  ...a18Feeds,
  ...a19Feeds,
  ...a20Feeds,
]
