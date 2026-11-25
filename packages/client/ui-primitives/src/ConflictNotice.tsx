/** Revision conflict actions for draft editors. */
import { Button } from './Button.tsx'

/** Present the owner's conflict explanation and two explicit resolution actions.
 * @param props - localized copy and handlers for the current draft.
 * @returns an alert with the available choices.
 */
export function ConflictNotice(props: {
  title: string
  body: string
  reloadLabel: string
  keepLabel: string
  onReload: () => void
  onKeepMine: () => void
}) {
  return <section role="alert">
    <strong>{props.title}</strong><p>{props.body}</p>
    <Button variant="outline" onClick={props.onReload}>{props.reloadLabel}</Button>
    <Button onClick={props.onKeepMine}>{props.keepLabel}</Button>
  </section>
}
