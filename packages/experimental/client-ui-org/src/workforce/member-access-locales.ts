/** Labels for the human member’s scoped Space access and organizational assignments. */

/** English member drawer copy. */
export const memberAccessEn = {
  'memberAccess.space': 'Space access',
  'memberAccess.spaceRole': 'Space role',
  'memberAccess.roles': 'Organizational roles',
  'memberAccess.noRoles': 'No visible role assignments.',
  'memberAccess.circles': 'Circles',
  'memberAccess.noCircles': 'No visible circle memberships.',
  'memberAccess.openRole': 'Open {role} in {circle}',
}

/** Simplified Chinese member drawer copy. */
export const memberAccessZh: Record<keyof typeof memberAccessEn, string> = {
  'memberAccess.space': '空间权限',
  'memberAccess.spaceRole': '空间角色',
  'memberAccess.roles': '组织岗位',
  'memberAccess.noRoles': '没有可见的岗位指派',
  'memberAccess.circles': '所属圈子',
  'memberAccess.noCircles': '没有可见的圈子归属',
  'memberAccess.openRole': '查看{circle}的{role}岗位',
}
