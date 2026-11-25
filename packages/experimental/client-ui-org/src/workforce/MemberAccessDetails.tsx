/** Space access, role assignments, and circle memberships shown in the human member drawer. */

import { useId, type ReactNode } from 'react'
import { IconChevronRightOutlineRegular, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import type { WorkforceTranslate } from './model.ts'
import type { WorkforceMemberView } from './types.ts'
import css from './MemberAccessDetails.module.css'

/**
 * Present membership and the assignment data filtered by the Host for the current viewer.
 * @param props - authorized directory record, localized Space role, and optional chart navigation.
 * @returns the member drawer’s Space role, organization roles, and circles.
 */
export function MemberAccessDetails({ member, spaceRole, t, openRole }: {
  readonly member: Pick<WorkforceMemberView, 'assignments' | 'circles'>
  readonly spaceRole: string
  readonly t: WorkforceTranslate
  readonly openRole?: ((roleId: string) => void) | undefined
}): ReactNode {
  const uid = useId()
  const assignments = member.assignments ?? []
  return <div className={css.sections}>
    <section className={css.section} aria-labelledby={`${uid}-access`}>
      <h3 id={`${uid}-access`}>{t('memberAccess.space')}</h3>
      <dl className={css.card}>
        <div className={css.access}>
          <dt>{t('memberAccess.spaceRole')}</dt>
          <dd><Tag tone="info">{spaceRole}</Tag></dd>
        </div>
      </dl>
    </section>
    <section className={css.section} aria-labelledby={`${uid}-roles`}>
      <h3 id={`${uid}-roles`}>{t('memberAccess.roles')}</h3>
      {assignments.length === 0
        ? <p className={css.empty}>{t('memberAccess.noRoles')}</p>
        : <ul className={`${css.card} ${css.list}`}>{assignments.map(({ roleId, role, circle }) => {
          const description = <span className={css.description}>
            <span>{role}</span><span className={css.secondary}>{circle}</span>
          </span>
          return <li key={roleId}>
            {openRole === undefined ? <span className={css.row}>{description}</span>
              : <button type="button" className={css.row} aria-label={t('memberAccess.openRole', { role, circle })}
                onClick={() => { openRole(roleId) }}>
                {description}<IconChevronRightOutlineRegular size={14} aria-hidden="true" />
              </button>}
          </li>
        })}</ul>}
    </section>
    <section className={css.section} aria-labelledby={`${uid}-circles`}>
      <h3 id={`${uid}-circles`}>{t('memberAccess.circles')}</h3>
      {member.circles.length === 0 ? <p className={css.empty}>{t('memberAccess.noCircles')}</p>
        : <ul className={`${css.list} ${css.circles}`}>{member.circles.map(circle => <li key={circle.id}>
          <Tag tone="info" className={css.circleTag}>{circle.name}</Tag>
        </li>)}</ul>}
    </section>
  </div>
}
