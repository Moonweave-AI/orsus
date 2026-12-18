/** Desktop Host runtime and Electron launchers for package installation. */

import { delimiter, join } from 'node:path'

/**
 * The standalone Node runtime supplies the authenticated TLS-PSK streams used by remote helpers.
 * @param root - Materialized primary runtime distributed with Desktop.
 * @returns Absolute path to its Node executable.
 */
export function desktopHostNode(root: string): string {
  return join(root, 'dependencies', 'node', 'bin', process.platform === 'win32' ? 'node.exe' : 'node')
}

/**
 * Select Electron's Node mode and the shell launcher used by package scripts.
 * @param executable - Electron executable running the application.
 * @param bin - Directory containing the node shell launcher.
 * @param environment - Caller environment preserved for plugin execution.
 * @returns Environment for a Node-mode child process.
 */
export function desktopNodeEnvironment(executable: string, bin: string | undefined, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...environment,
    ELECTRON_RUN_AS_NODE: '1',
    ...(bin === undefined ? {} : { ORSUS_DESKTOP_NODE_EXECUTABLE: executable, PATH: `${bin}${delimiter}${environment.PATH ?? ''}` }),
  }
}
