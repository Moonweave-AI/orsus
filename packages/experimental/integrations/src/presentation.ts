/**
 * What makes one app different inside the shared frame. Every app page, tool card, and approval has the same layout,
 * type, spacing, and controls; an app says here which content it shows, in which form, and with which colour. The forms
 * are a closed set, so a new app never brings its own layout.
 * @module @moonweaveai/orsus-experimental-integrations/presentation
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { LocalText } from './types.ts'

/** Name of a value in one result row. A dot reads a nested value, such as `author.name`. */
export type FieldName = string

/** Meaning of a state value, drawn as a colour with its word beside it. */
export type StateTone = 'neutral' | 'active' | 'good' | 'warning' | 'bad'

/** How a state value is shown. */
export interface StateField {
  /** Row value that holds the state. */
  readonly field: FieldName
  /** Word and tone for each known value; an unknown value is shown as it is, neutral. */
  readonly values: Readonly<Record<string, { readonly label: LocalText; readonly tone: StateTone }>>
}

/** How the rows of a result are drawn. `rows` names the list inside the result data; absent when the data is the list. */
export type ResultView =
  /** Things with a title and a state: issues, pull requests, tasks, alerts, papers. */
  | {
    readonly kind: 'items'
    readonly rows?: FieldName
    readonly title: FieldName
    /** Up to three quiet values under the title. */
    readonly details?: readonly FieldName[]
    readonly state?: StateField
    /** Person shown at the end of the row. */
    readonly person?: FieldName
    /** Date shown at the end of the row. */
    readonly at?: FieldName
    readonly tags?: FieldName
    readonly url?: FieldName
    /** Value that groups the rows, such as a list or a project. */
    readonly group?: FieldName
  }
  /** A conversation: author, text, time, and the channel or topic. */
  | { readonly kind: 'messages'; readonly rows?: FieldName; readonly author: FieldName; readonly text: FieldName; readonly at?: FieldName; readonly place?: FieldName; readonly url?: FieldName }
  /** Files and folders. */
  | { readonly kind: 'files'; readonly rows?: FieldName; readonly name: FieldName; readonly folder?: FieldName; readonly size?: FieldName; readonly at?: FieldName; readonly url?: FieldName }
  /** Appointments on a day line. */
  | { readonly kind: 'agenda'; readonly rows?: FieldName; readonly title: FieldName; readonly start: FieldName; readonly end?: FieldName; readonly place?: FieldName; readonly url?: FieldName; readonly state?: StateField }
  /** Numbers, each with a name and, when `series` holds a list of numbers, a small line. */
  | { readonly kind: 'figures'; readonly rows?: FieldName; readonly name: FieldName; readonly value: FieldName; readonly unit?: FieldName; readonly series?: FieldName; readonly state?: StateField }
  /** Rows and columns. Without `columns` the keys of the first row are the columns. */
  | { readonly kind: 'table'; readonly rows?: FieldName; readonly columns?: readonly { readonly field: FieldName; readonly label: LocalText }[] }
  /** Text to read: a page, a paper, an answer of a model. */
  | { readonly kind: 'document'; readonly title?: FieldName; readonly text: FieldName; readonly format: 'plain' | 'markdown' | 'code'; readonly url?: FieldName }
  /** A drawing the app returned as SVG. */
  | { readonly kind: 'image'; readonly svg: FieldName; readonly title?: FieldName }

/** One live view of a connected account, shown on the app page and beside a conversation. */
export interface LiveView {
  /** Id unique inside the app. */
  readonly id: string
  /** Name in the product's own words, such as "Pull requests" or "Topics". */
  readonly title: LocalText
  /** Read operation that fills it. */
  readonly operation: string
  /** Input of the operation. */
  readonly input: JsonValue
  /** What to say when nothing is there. */
  readonly empty: LocalText
  /** Operation a member can run on one row, such as completing a task; `input` values may name row fields as `{{field}}`. */
  readonly action?: { readonly operation: string; readonly label: LocalText; readonly input: Readonly<Record<string, JsonValue>> }
}

/** How the content of a change looks before it is approved, in the form the product itself uses. Fields name input values. */
export type DraftView =
  /** A chat message or a comment. */
  | { readonly kind: 'message'; readonly to: readonly FieldName[]; readonly text: FieldName }
  /** A letter. */
  | { readonly kind: 'mail'; readonly to: FieldName; readonly subject: FieldName; readonly text: FieldName }
  /** A new thing with a title and a text: an issue, a task, a page. */
  | { readonly kind: 'entry'; readonly place?: FieldName; readonly title: FieldName; readonly text?: FieldName; readonly details?: readonly FieldName[] }
  /** An appointment. */
  | { readonly kind: 'event'; readonly title: FieldName; readonly start: FieldName; readonly end?: FieldName; readonly place?: FieldName }

/** The part of an account that agents may use, chosen in the product's own words: repositories, channels, folders. */
export interface AppScope {
  /** Name, such as "Repositories". */
  readonly title: LocalText
  /** Read operation that lists the choices. */
  readonly operation: string
  /** Input of the operation. */
  readonly input: JsonValue
  /** Row value that identifies a choice. */
  readonly value: FieldName
  /** Row value to show; the identifying value when absent. */
  readonly label?: FieldName
  /** Input name that carries the choice in every operation it limits, such as `repository`. */
  readonly parameter: string
}

/** Everything that differs between apps in the shared frame. */
export interface AppPresentation {
  /** The product's own colour as `#rrggbb`. The interface uses it only as a soft tint and checks its contrast. */
  readonly accent: string
  /** Live views, the most useful one first; one to three. */
  readonly views: readonly LiveView[]
  /** Form of each read result in a conversation, by operation id. */
  readonly results: Readonly<Record<string, ResultView>>
  /** Form of each change before approval, by operation id; the exact text of `preview` stays available for all. */
  readonly drafts?: Readonly<Record<string, DraftView>>
  /** Part of the account that agents may use. */
  readonly scope?: AppScope
}
