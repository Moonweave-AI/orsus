/**
 * Start command of a Chromium whose HTTPS connections name their server in clear text. The egress proxy refuses encrypted
 * server names, and Chromium sends that field on every HTTPS connection unless it is turned off.
 * @module @moonweaveai/orsus-experimental-environment/browser-server-names
 */

const PROFILE_OPTION = '--user-data-dir='

/** Node program, run with the profile directory as its argument: keeps the other settings and replaces the file in one step. */
const SETTINGS_PROGRAM = `
const { mkdirSync, readFileSync, renameSync, writeFileSync } = require('node:fs')
const directory = process.argv[1], file = directory + '/Local State'
let state = {}
try { state = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
if (state.ssl?.ech_enabled !== false) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const next = file + '.orsus-' + process.pid
  writeFileSync(next, JSON.stringify({ ...state, ssl: { ...state.ssl, ech_enabled: false } }), { mode: 0o600 })
  renameSync(next, file)
}
`

/**
 * Turn off encrypted server names in the profile of a Chromium command before it starts. Images carry the same setting as
 * a managed policy; this covers environments that keep an image made without it. A settings file that cannot be changed is
 * reported on standard error, and the browser starts anyway.
 * @param argv - command that starts Chromium, with an optional leading `env`.
 * @returns the command with the settings step in front, or `argv` itself when it names no profile directory.
 */
export function withClearServerNames(argv: readonly string[]): readonly string[] {
  const profile = argv.find(argument => argument.startsWith(PROFILE_OPTION))?.slice(PROFILE_OPTION.length)
  if (profile === undefined || profile === '') return argv
  // `exec` keeps the process id, so stopping the command still stops the browser.
  return ['sh', '-c', 'node -e "$1" -- "$2" || :; shift 2; exec "$@"', 'orsus-browser', SETTINGS_PROGRAM, profile, ...argv]
}
