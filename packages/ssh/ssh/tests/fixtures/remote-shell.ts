/** The part of a server's login shell that the in-memory SSH stand-ins reproduce. */

/** The command {@link runRemoteShell} splits: one `echo` of the start marker, then the launch command. */
const MARKED_COMMAND = /^echo (orsus-start-[0-9a-f]{32}); (.+)$/u

/**
 * Print the start marker of a remote command line, as the server's shell does before it starts the helper.
 * @param argv - arguments the client gave OpenSSH; the last one is the remote command line.
 * @param stdout - stream that carries the stand-in's output to the client.
 * @returns the launch command that follows the marker.
 * @throws Error when the command line does not announce its program first.
 */
export function runRemoteShell(argv: readonly string[], stdout: NodeJS.WritableStream): string {
  const [, marker, command] = MARKED_COMMAND.exec(argv.at(-1) ?? '') ?? []
  if (marker === undefined || command === undefined) throw new Error(`remote command without a start marker: ${argv.at(-1)}`)
  stdout.write(`${marker}\n`)
  return command
}
