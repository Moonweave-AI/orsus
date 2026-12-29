#!/usr/bin/env node
// Stand-in for a CLI that prints plain text.
if (process.argv.includes('--version')) { console.log('aider 0.86.1'); process.exit(0) }
console.log('Reading the files...')
await new Promise(resolve => setTimeout(resolve, 1000))
console.log('Done: nothing needed to change.')
