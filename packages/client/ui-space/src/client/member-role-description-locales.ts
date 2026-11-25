/** Labels for editing the saved description of a human Space member. */

/** Simplified Chinese member-description labels. */
export const zh = {
  'space.memberDescriptionEdit': '编辑角色描述',
  'space.memberDescription': '角色描述',
  'space.memberDescriptionFailed': '无法确认角色描述已保存。草稿已保留，可重试。',
  'space.memberDescriptionConflict': '角色描述已被修改。请核对当前保存的内容，然后继续编辑草稿。',
  'space.memberDescriptionCurrent': '当前保存的角色描述',
  'space.memberDescriptionEmpty': '未填写',
  'space.memberDescriptionContinue': '继续编辑草稿',
  'space.memberRemoveConsequences': '将撤销该成员的空间访问权限和现有登录。成员记录会保留。',
} as const

/** English member-description labels. */
export const en: Record<keyof typeof zh, string> = {
  'space.memberDescriptionEdit': 'Edit role description',
  'space.memberDescription': 'Role description',
  'space.memberDescriptionFailed': 'The role description save could not be confirmed. Your draft is available to retry.',
  'space.memberDescriptionConflict': 'The role description changed. Check the saved description before continuing your draft.',
  'space.memberDescriptionCurrent': 'Saved role description',
  'space.memberDescriptionEmpty': 'None',
  'space.memberDescriptionContinue': 'Continue editing draft',
  'space.memberRemoveConsequences': 'This will revoke the member’s Space access and current sign-ins. Their membership record is retained.',
}
