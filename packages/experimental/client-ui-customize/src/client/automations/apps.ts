/** Connected apps as the Automations page reads them: what each connection can report and do. */
import type { JsonValue } from '@moonweaveai/orsus-util-values'

/** Text in both interface languages. */
export interface LocalPair {
  readonly en: string
  readonly zh: string
}

/** One change a connected account can report. */
export interface ConnectionTrigger {
  readonly id: string
  readonly title: LocalPair
  /** Names of the event values with their meaning. */
  readonly fields: Readonly<Record<string, LocalPair>>
}

/** One thing a connected account can do. */
export interface ConnectionOperation {
  readonly id: string
  readonly title: LocalPair
  readonly effect: 'read' | 'write' | 'send' | 'delete'
  /** JSON Schema of the input. */
  readonly input: JsonValue
}

/** One connected account with the abilities of its app. */
export interface AutomationConnection {
  readonly id: string
  readonly app: string
  readonly appName: string
  readonly label: string
  readonly family: string
  readonly triggers: readonly ConnectionTrigger[]
  readonly operations: readonly ConnectionOperation[]
}

/** State of the connected-app read. `absent` means this deployment has no integrations service. */
export interface AppsModel {
  readonly status: 'absent' | 'loading' | 'ready' | 'error'
  readonly connections: readonly AutomationConnection[]
}

/** A page without an integrations service. */
export const NO_APPS: AppsModel = { status: 'absent', connections: [] }

/** The parts of the `integrations` Remote's directory answer this page reads. */
export interface DirectorySlice {
  readonly apps: readonly {
    readonly id: string
    readonly name: string
    readonly family: string
    readonly operations: readonly ConnectionOperation[]
    readonly triggers: readonly ConnectionTrigger[]
  }[]
  readonly connections: readonly {
    readonly id: string
    readonly app: string
    readonly label: string
  }[]
}

/**
 * Join connections with the abilities of their apps.
 * @param directory - answer of `integrations.directory()`.
 * @returns the connections in the order the Host lists them; one whose app is not installed can do nothing.
 */
export function connectionsOf(directory: DirectorySlice): readonly AutomationConnection[] {
  return directory.connections.map((connection) => {
    const app = directory.apps.find(candidate => candidate.id === connection.app)
    return {
      id: connection.id,
      app: connection.app,
      appName: app?.name ?? connection.app,
      label: connection.label,
      family: app?.family ?? '',
      triggers: app?.triggers ?? [],
      operations: app?.operations ?? [],
    }
  })
}

/**
 * Pick the text for the interface language.
 * @param text - both languages.
 * @returns Chinese when the document language is Chinese, otherwise English.
 */
export function localText(text: LocalPair): string {
  return document.documentElement.lang.toLowerCase().startsWith('zh') ? text.zh : text.en
}
