/** `skill` and `skillFolders` namespace dictionaries: the tool row and the trusted-folder controls. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'skill'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'row.title': '加载技能',
  'row.running': '正在加载 skill',
  'row.preparing': '准备加载技能',
  'row.failed': 'skill 加载失败',
  'row.stopped': 'skill 加载已中止',
  'row.instructions': '说明',
  'row.inspect': '查看',
  'menu.userOnly': '仅用户',
} satisfies Record<string, string>

/** The skill namespace key union. */
export type SkillKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'row.title': 'Skill',
  'row.running': 'Loading skill',
  'row.preparing': 'Preparing to load a skill',
  'row.failed': 'Skill load failed',
  'row.stopped': 'Skill load stopped',
  'row.instructions': 'Instructions',
  'row.inspect': 'Inspect',
  'menu.userOnly': 'user-only',
} satisfies Record<SkillKey, string>

/** Dictionary namespace of the trusted-folder controls. */
export const FOLDERS_NS = 'skillFolders'

/** Simplified Chinese dictionary of the controls (the key-set source of truth). */
export const foldersZh = {
  'folders.section': '受信任的文件夹',
  'folders.untrusted': '这些文件夹中的技能未加载',
  'folders.untrustedHint': '信任文件夹后，其中的项目技能才会加载',
  'folders.skills': '技能：{names}',
  'folders.trust': '信任此文件夹',
  'folders.trusted': '已信任的文件夹',
  'folders.trustedHint': '其中的技能只在该文件夹的会话中加载',
  'folders.opened': '{folder} 已添加为工作区。如果其中有项目技能，它会列在这里。',
  'folders.emptyTitle': '信任文件夹，使用其中的项目技能',
  'folders.emptyBody': '项目文件夹可以自带技能。只有你信任该文件夹后，Orsus 才会加载这些技能，并且只在该文件夹的会话中使用。',
  'folders.emptyHint': '打开一个在 .orsus/skills、.dsh/skills 或 .agents/skills 中带有技能的文件夹，它就会出现在这里等待信任。',
  'folders.check': '重新检查',
  'folders.open': '打开文件夹',
  'folders.noSkills': '{folder} 已添加为工作区，但其中没有需要信任的项目技能。',
  'folders.loading': '正在加载受信任的文件夹',
  'folders.lockedTitle': '受信任的文件夹由所有者管理',
  'folders.lockedBody': '信任文件夹后，智能体会按其中的指示行动，因此只有所有者可以查看和修改此列表。',
  'folders.loadTitle': '无法加载受信任的文件夹',
  'folders.loadFailed': 'Orsus 未能读取列表：{message}',
  'folders.withdraw': '撤销信任',
  'folders.confirmTitle': '信任这个文件夹？',
  'folders.confirmBody': '信任后，智能体会加载该文件夹 .orsus/skills、.dsh/skills 和 .agents/skills 中的技能并按其中的指示行动，之后新增或修改的技能也会加载。请仅信任你了解来源的文件夹。',
  'folders.cancel': '取消',
  'folders.close': '关闭',
  'folders.ownerOnly': '只有所有者可以管理受信任的文件夹',
  'folders.failed': '无法处理受信任的文件夹：{message}',
  'folders.retry': '重试',
} satisfies Record<string, string>

/** The `skillFolders` namespace key union. */
export type SkillFoldersKey = keyof typeof foldersZh

/** English dictionary of the controls. */
export const foldersEn = {
  'folders.section': 'Trusted folders',
  'folders.untrusted': 'Skills in these folders are not loaded',
  'folders.untrustedHint': 'Project skills load only after you trust their folder.',
  'folders.skills': 'Skills: {names}',
  'folders.trust': 'Trust this folder',
  'folders.trusted': 'Trusted folders',
  'folders.trustedHint': 'Their skills load only in Sessions of that folder.',
  'folders.opened': '{folder} is a Workspace now. It is listed here if it has project skills.',
  'folders.emptyTitle': 'Trust a folder to use its project skills',
  'folders.emptyBody': 'A project folder can carry its own skills. Orsus loads them only after you trust the folder, and only in Sessions of that folder.',
  'folders.emptyHint': 'Open a folder that has skills in .orsus/skills, .dsh/skills, or .agents/skills, and it is offered here to trust.',
  'folders.check': 'Check again',
  'folders.open': 'Open a folder',
  'folders.noSkills': '{folder} is a Workspace now, but it has no project skills to trust.',
  'folders.loading': 'Loading trusted folders',
  'folders.lockedTitle': 'The owner manages trusted folders',
  'folders.lockedBody': 'Trusting a folder lets agents act on its instructions, so only the owner can see and change this list.',
  'folders.loadTitle': 'Trusted folders did not load',
  'folders.loadFailed': 'Orsus could not read the list: {message}',
  'folders.withdraw': 'Withdraw trust',
  'folders.confirmTitle': 'Trust this folder?',
  'folders.confirmBody': 'Agents will load the skills in its .orsus/skills, .dsh/skills, and .agents/skills and act on their instructions, including skills added or changed later. Trust only a folder whose contents you know.',
  'folders.cancel': 'Cancel',
  'folders.close': 'Close',
  'folders.ownerOnly': 'Only the owner can manage trusted folders.',
  'folders.failed': 'Trusted folders could not be updated: {message}',
  'folders.retry': 'Retry',
} satisfies Record<SkillFoldersKey, string>
