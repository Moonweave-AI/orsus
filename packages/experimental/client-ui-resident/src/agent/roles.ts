/** Choices derived from the organization chart. */

import type { BindableCircle } from '../client/port.ts'

/**
 * List the roles nobody holds in unarchived circles. Assigning a held role would end the holder's assignment, so
 * only these are offered.
 * @param circles - visible circles.
 * @returns vacant roles labelled with their circle.
 */
export function vacantRoles(circles: readonly BindableCircle[]): readonly { readonly id: string; readonly label: string }[] {
  return circles.filter(circle => circle.archivedAt === undefined).flatMap(circle =>
    circle.roles.filter(role => !role.filled).map(role => ({ id: role.id, label: `${circle.name} · ${role.name}` })))
}
