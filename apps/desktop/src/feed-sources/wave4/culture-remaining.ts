/** Native account and discovery readers for music, books, art, and games. */
import { artstationCultureFeed } from './culture-artstation.ts'
import { bandcampCultureFeed } from './culture-bandcamp.ts'
import { behanceCultureFeed } from './culture-behance.ts'
import { epicWishlistCultureFeed } from './culture-epic.ts'
import { goodreadsCultureFeed } from './culture-goodreads.ts'
import { letterboxdCultureFeed } from './culture-letterboxd.ts'
import { planetMinecraftCultureFeed } from './culture-planetminecraft.ts'
import { steamCultureFeed } from './culture-steam.ts'
import { writeAsStatsFeed } from './culture-writeas.ts'

/** Desktop feed descriptors contributed by the culture integrations. */
export const cultureRemainingFeeds = [
  artstationCultureFeed,
  bandcampCultureFeed,
  behanceCultureFeed,
  epicWishlistCultureFeed,
  goodreadsCultureFeed,
  letterboxdCultureFeed,
  planetMinecraftCultureFeed,
  steamCultureFeed,
  writeAsStatsFeed,
]
