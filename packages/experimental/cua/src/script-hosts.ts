/** Programs whose window runs whatever it is told to, so a lasting application grant would cover any program. */

/** Executable names without extension, lower case. */
const NAMES: ReadonlySet<string> = new Set([
  // Shells and terminals.
  'cmd', 'powershell', 'powershell_ise', 'pwsh', 'bash', 'sh', 'zsh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'nu',
  'wsl', 'wslhost', 'ubuntu', 'debian', 'mintty', 'conhost', 'openconsole', 'wt', 'windowsterminal',
  'terminal', 'iterm2', 'gnome-terminal', 'gnome-terminal-server', 'ptyxis', 'kgx', 'konsole', 'xterm', 'uxterm',
  'alacritty', 'kitty', 'wezterm', 'wezterm-gui', 'foot', 'tilix', 'terminator', 'xfce4-terminal', 'lxterminal',
  'ghostty', 'warp', 'rxvt', 'urxvt',
  // Script and code hosts.
  'wscript', 'cscript', 'mshta', 'rundll32', 'regsvr32', 'msiexec', 'osascript', 'script editor', 'automator',
  'java', 'javaw', 'dotnet', 'electron', 'wine', 'wine64', 'gjs', 'gjs-console',
  // Windows windows that host other programs: the Run dialog and Store app frames.
  'explorer', 'applicationframehost',
])

/** Versioned interpreter names, for example `python3.12` or `node22`. */
const VERSIONED = /^(?:python|pythonw|pypy|py|pyw|perl|ruby|php|lua|node|nodejs|deno|bun|electron)[\d.]*$/u

/**
 * Whether an application only runs other code, judged by its executable file name.
 * @param executablePath - Windows or POSIX path of the running executable.
 * @returns true when "Always allow" must not be offered for it, and a saved grant must not be honoured.
 */
export function runsOtherPrograms(executablePath: string): boolean {
  const file = executablePath.split(/[\\/]/u).at(-1)?.toLowerCase() ?? ''
  const name = file.replace(/\.(?:exe|com)$/u, '')
  return NAMES.has(name) || VERSIONED.test(name)
}
