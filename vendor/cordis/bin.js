#!/usr/bin/env node

import { Context } from '@moonweaveai/cordis'
import { pathToFileURL } from 'node:url'
import Loader from '@moonweaveai/cordis-plugin-loader'

const ctx = new Context()
ctx.baseUrl = pathToFileURL(process.cwd()).href + '/'

await ctx.plugin(Loader)
await ctx.loader.create({
  name: '@moonweaveai/cordis-plugin-include',
  config: {
    path: './cordis.yml',
  },
})
