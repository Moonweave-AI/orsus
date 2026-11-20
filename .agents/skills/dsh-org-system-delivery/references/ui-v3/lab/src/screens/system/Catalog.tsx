/** Catalog: every ds component and every restyled real primitive, with states. */
import { useRef, useState } from 'react'
import { Button as RealButton } from '@prim/Button.tsx'
import { InlineEditor } from '@prim/InlineEditor.tsx'
import { Pill } from '@prim/Pill.tsx'
import { Tag } from '@prim/Tag.tsx'
import { StateDot } from '@prim/StateDot.tsx'
import { DisclosureRow } from '@prim/DisclosureRow.tsx'
import { Toast } from '@prim/Toast.tsx'
import { HoverCard } from '@prim/HoverCard.tsx'
import { RiskConfirmation } from '@prim/RiskConfirmation.tsx'
import { ConfigField } from '@prim/ConfigField.tsx'
import { PathLabel } from '@prim/PathLabel.tsx'
import { Menu } from '@prim/Menu.tsx'
import {
  Avatar, AvatarStack, BentoCell, BentoGrid, BoardCard, CardBody, CardFooter, CardHeader, Illustration, illustrationVariants, KpiCard, Stat, BoardColumn, Breadcrumb, Button, Card, Checkbox, Combobox, ConflictNotice, DataTable, Dialog, EmptyState, Field,
  FilterBar, IconArchive, IconBell, IconCalendar, IconChat, IconCheck, IconDownload, IconEdit, IconInbox, IconPlus, IconSearch, IconSettings, IconTrash,
  Kbd, ListRow, MemberPicker, Notice, PageHeader, ProgressBar, ProgressRing, Radio, RadioCard, RadioGroup, Segmented, Select, ShortcutKeys, Sheet, Skeleton,
  SkeletonRows, Sparkline, StatStrip, StatusChip, Stepper, Switch, Tabs, TextArea, TextInput, Timeline, Tooltip, confirm, statuses, toast, type Column, type Status,
} from '../../ds/index.ts'
import { Demo, Section, useTx } from './demo.tsx'
import { PreviewControls } from './PreviewControls.tsx'
import css from './system.module.css'

interface Person { id: string; name: string; role: string; load: number; status: Status; kind: 'human' | 'agent' }

const people: readonly Person[] = [
  { id: 'p1', name: 'Mira Okafor', role: 'Head of Ops', load: 82, status: 'done', kind: 'human' },
  { id: 'p2', name: 'Atlas', role: 'Research agent', load: 64, status: 'running', kind: 'agent' },
  { id: 'p3', name: '林子墨', role: '产品经理', load: 41, status: 'needs-you', kind: 'human' },
  { id: 'p4', name: 'Ledger', role: 'Finance agent', load: 12, status: 'probation', kind: 'agent' },
]

/** The Catalog screen body. */
export function Catalog() {
  const tx = useTx()
  const [tab, setTab] = useState('overview')
  const [pillTab, setPillTab] = useState('a')
  const [seg, setSeg] = useState('list')
  const [sw, setSw] = useState(true)
  const [chk, setChk] = useState(true)
  const [radio, setRadio] = useState('team')
  const [plan, setPlan] = useState('pro')
  const [text, setText] = useState('')
  const [sel, setSel] = useState('')
  const [combo, setCombo] = useState('atlas')
  const [multi, setMulti] = useState<string[]>(['p1', 'p2'])
  const [member, setMember] = useState('p2')
  const [open, setOpen] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [dialog, setDialog] = useState(false)
  const [risk, setRisk] = useState(false)
  const [ack, setAck] = useState(false)
  const [menu, setMenu] = useState(false)
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [view, setView] = useState('list')
  const [disc, setDisc] = useState(false)
  const [editing, setEditing] = useState(tx('Draft the quarterly summary', '起草季度总结'))
  const [realToast, setRealToast] = useState(0)
  const [cfg, setCfg] = useState('')
  const [selected, setSelected] = useState<string | null>('b2')
  const anchor = useRef<HTMLDivElement>(null)

  const columns: Column<Person>[] = [
    { key: 'name', header: tx('Member', '成员'), render: p => <span className={css.row}><Avatar kind={p.kind} name={p.name} size={24} />{p.name}</span> },
    { key: 'role', header: tx('Role', '职位'), hideBelow: 480 },
    { key: 'status', header: tx('Status', '状态'), render: p => <StatusChip status={p.status} label={statusLabel(p.status, tx)} /> },
    { key: 'load', header: tx('Load', '负载'), numeric: true, render: p => `${p.load}%` },
  ]

  return (
    <div className={css.page}>
      <header className={css.pageHead}>
        <h1 className={css.pageTitle}>{tx('Component catalog', '组件目录')}</h1>
        <p className={css.pageLead}>{tx('Restyled product primitives and the shared v3 components, with their states. Hover, press and tab through any control to see the live states.', '重新设计的产品原语与 v3 共享组件及其状态。可悬停、按下或用 Tab 键遍历以查看实时状态。')}</p>
        <PreviewControls />
      </header>

      <Section id="buttons" title={tx('Buttons', '按钮')} note={tx('Real @prim/Button wrapped by ds/Button. Only primary is filled; secondary is ghost with a subtle fill; ghost (default) is text-only. Heights 28 / 32 / 40.', '基于真实 @prim/Button。只有 primary 是实心；secondary 为带浅底的幽灵按钮；ghost（默认）为纯文字。高度 28 / 32 / 40。')}>
        <div className={css.demos}>
          {(['primary', 'accent', 'secondary', 'ghost', 'danger', 'danger-soft', 'link'] as const).map(v => (
            <Demo key={v} label={v}>
              <Button variant={v} size="sm">{tx('Small', '小')}</Button>
              <Button variant={v}>{tx('Default', '默认')}</Button>
              <Button variant={v} size="lg">{tx('Large', '大')}</Button>
            </Demo>
          ))}
          <Demo label={tx('With icon · icon-only', '图标 · 仅图标')}>
            <Button variant="primary" icon={<IconPlus size={16} />}>{tx('New task', '新建任务')}</Button>
            <Button variant="secondary" icon={<IconDownload size={16} />}>{tx('Export', '导出')}</Button>
            <Button variant="ghost" iconOnly icon={<IconSettings size={16} />} aria-label={tx('Settings', '设置')} />
            <Button variant="secondary" iconOnly size="sm" icon={<IconEdit size={14} />} aria-label={tx('Edit', '编辑')} />
            <Button variant="accent" iconOnly round size="lg" icon={<IconPlus size={16} />} aria-label={tx('Add', '添加')} />
          </Demo>
          <Demo label={tx('Loading · disabled', '加载中 · 禁用')}>
            <Button variant="primary" loading>{tx('Saving', '保存中')}</Button>
            <Button variant="secondary" loading>{tx('Syncing', '同步中')}</Button>
            <Button variant="primary" disabled>{tx('Disabled', '禁用')}</Button>
            <Button variant="secondary" disabled>{tx('Disabled', '禁用')}</Button>
          </Demo>
          <Demo label={tx('Hold to confirm (1s)', '长按确认（1 秒）')}>
            <Button variant="danger" holdToConfirm onConfirm={() => toast({ title: tx('Agent offboarded', '智能体已离职'), tone: 'success' })} icon={<IconTrash size={16} />}>{tx('Hold to offboard', '长按办理离职')}</Button>
          </Demo>
          <Demo label={tx('Real primitive variants (@prim/Button)', '原语变体')}>
            <RealButton variant="primary">primary</RealButton>
            <RealButton variant="outline">outline</RealButton>
            <RealButton variant="ghost">ghost</RealButton>
            <RealButton variant="toolbar" size="sm">toolbar</RealButton>
          </Demo>
        </div>
      </Section>

      <Section id="inputs" title={tx('Inputs and fields', '输入与表单')}>
        <div className={css.demos}>
          <Demo label={tx('Text input · states', '文本输入 · 状态')}>
            <div className={css.stack}>
              <Field label={tx('Project name', '项目名称')} help={tx('Shown in the sidebar.', '显示在侧边栏。')}><TextInput value={text} onChange={e => { setText(e.target.value) }} placeholder={tx('Quarterly review', '季度回顾')} icon={<IconSearch size={16} />} /></Field>
              <Field label={tx('Email', '邮箱')} error={tx('Enter a valid address.', '请输入有效的邮箱地址。')} required><TextInput defaultValue="mira@" /></Field>
              <Field label={tx('Disabled', '禁用')}><TextInput disabled defaultValue={tx('Locked by admin', '已被管理员锁定')} /></Field>
            </div>
          </Demo>
          <Demo label={tx('Textarea · select', '多行文本 · 下拉')}>
            <div className={css.stack}>
              <Field label={tx('Goal description', '目标描述')}><TextArea placeholder={tx('What should this agent achieve?', '这个智能体要达成什么？')} /></Field>
              <Field label={tx('Role', '角色')}><Select value={sel} onChange={setSel} placeholder={tx('Choose a role', '选择角色')} options={[{ value: 'ops', label: tx('Operations', '运营') }, { value: 'fin', label: tx('Finance', '财务') }, { value: 'eng', label: tx('Engineering', '工程') }]} /></Field>
            </div>
          </Demo>
          <Demo label={tx('Combobox · single', '组合框 · 单选')}>
            <div className={css.stack}>
              <Combobox aria-label={tx('Agent', '智能体')} value={combo} onChange={setCombo} placeholder={tx('Pick an agent', '选择智能体')} searchPlaceholder={tx('Search agents', '搜索智能体')} options={[{ value: 'atlas', label: 'Atlas', description: tx('Research', '研究') }, { value: 'ledger', label: 'Ledger', description: tx('Finance', '财务') }, { value: 'scout', label: 'Scout', description: tx('Signals', '信号') }]} />
            </div>
          </Demo>
          <Demo label={tx('Member picker · multiple', '成员选择 · 多选')}>
            <div className={css.stack}>
              <MemberPicker multiple aria-label={tx('Assignees', '负责人')} value={multi} onChange={setMulti} people={people} placeholder={tx('Assign people', '指派成员')} />
              <MemberPicker aria-label={tx('Owner', '所有者')} value={member} onChange={setMember} people={people} placeholder={tx('Owner', '所有者')} />
            </div>
          </Demo>
          <Demo label={tx('Inline editor (real) · Enter saves, Esc cancels', '行内编辑（真实）')}>
            <InlineEditor value={editing} label={tx('Task title', '任务标题')} onChange={setEditing} onSave={() => toast({ title: tx('Saved', '已保存') })} onCancel={() => undefined} />
          </Demo>
          <Demo label={tx('Config field (real)', '配置字段（真实）')}>
            <div className={css.stack}>
              <ConfigField label="API_BASE_URL" value={cfg} secret={false} choices={[]} disabled={false} overridden={cfg !== ''} invalid={false} labels={{ reset: tx('Reset', '重置'), inherited: tx('Inherited', '继承'), invalid: tx('Invalid value', '无效值') }} onChange={setCfg} onReset={() => { setCfg('') }} />
              <ConfigField label="SECRET_TOKEN" value="••••" secret choices={[]} disabled={false} overridden invalid labels={{ reset: tx('Reset', '重置'), inherited: tx('Inherited', '继承'), invalid: tx('Invalid value', '无效值') }} onChange={() => undefined} onReset={() => undefined} />
            </div>
          </Demo>
        </div>
      </Section>

      <Section id="selection" title={tx('Selection controls', '选择控件')}>
        <div className={css.demos}>
          <Demo label={tx('Switch · on / off / disabled', '开关 · 开 / 关 / 禁用')}>
            <div className={css.stack}>
              <Switch label={tx('Auto-approve low risk', '自动批准低风险')} description={tx('Approvals under $5 skip the queue.', '低于 $5 的审批将跳过队列。')} checked={sw} onChange={setSw} />
              <Switch label={tx('Daily digest', '每日摘要')} checked={false} onChange={() => undefined} />
              <Switch label={tx('Locked by policy', '受策略锁定')} checked disabled onChange={() => undefined} />
            </div>
          </Demo>
          <Demo label={tx('Checkbox', '复选框')}>
            <div className={css.stack}>
              <Checkbox label={tx('Notify on completion', '完成时通知')} checked={chk} onChange={setChk} />
              <Checkbox label={tx('Unchecked', '未选中')} checked={false} onChange={() => undefined} />
              <Checkbox label={tx('Disabled', '禁用')} checked disabled onChange={() => undefined} />
            </div>
          </Demo>
          <Demo label={tx('Radio · radio card', '单选 · 卡片')}>
            <div className={css.stack}>
              <RadioGroup name="audience" label={tx('Audience', '受众')} value={radio} onChange={setRadio} options={[{ value: 'me', label: tx('Only me', '仅自己') }, { value: 'team', label: tx('My team', '我的团队'), description: tx('Everyone in this Space', '此空间内所有人') }, { value: 'all', label: tx('Anyone with the link', '任何有链接的人'), disabled: true }]} />
              <RadioGroup name="plan" label={tx('Plan', '方案')} appearance="card" value={plan} onChange={setPlan} options={[{ value: 'free', label: tx('Starter', '入门版'), description: tx('1 Space', '1 个空间'), icon: <IconInbox size={16} /> }, { value: 'pro', label: tx('Pro', '专业版'), description: tx('Unlimited agents', '不限智能体'), icon: <IconCheck size={16} /> }]} />
              <div className={css.row}><Radio name="x" value="1" checked={false} onChange={() => undefined} label={tx('Standalone radio', '独立单选')} /><RadioCard name="y" value="1" checked onChange={() => undefined} label={tx('Selected card', '已选卡片')} /></div>
            </div>
          </Demo>
          <Demo label={tx('Segmented (real SegmentedControl)', '分段控件')}>
            <Segmented label={tx('View', '视图')} value={seg} onChange={setSeg} options={[{ value: 'list', label: tx('List', '列表') }, { value: 'board', label: tx('Board', '看板') }, { value: 'timeline', label: tx('Timeline', '时间线') }, { value: 'x', label: tx('Disabled', '禁用'), disabled: true }]} />
          </Demo>
          <Demo label={tx('Tabs · underline (page level)', '标签页 · 下划线')} wide>
            <Tabs label={tx('Project sections', '项目分区')} value={tab} onChange={setTab} items={[{ value: 'overview', label: tx('Overview', '概览') }, { value: 'tasks', label: tx('Tasks', '任务'), count: 12 }, { value: 'agents', label: tx('Agents', '智能体'), count: 3 }, { value: 'activity', label: tx('Activity', '动态') }]} />
          </Demo>
          <Demo label={tx('Tabs · pill (in-card)', '标签页 · 胶囊')}>
            <Tabs appearance="pill" label={tx('Range', '范围')} value={pillTab} onChange={setPillTab} items={[{ value: 'a', label: tx('Day', '日') }, { value: 'b', label: tx('Week', '周') }, { value: 'c', label: tx('Month', '月') }]} />
          </Demo>
        </div>
      </Section>

      <Section id="badges" title={tx('Pills, tags, status', '胶囊、标签与状态')}>
        <div className={css.demos}>
          <Demo label={tx('Pill (real) · default / active', '胶囊（真实）')}>
            <Pill>{tx('All', '全部')}</Pill><Pill onClick={() => undefined}>{tx('Mine', '我的')}</Pill><Pill active onClick={() => undefined}>{tx('Needs you', '待你处理')}</Pill>
          </Demo>
          <Demo label={tx('Tag (real) · 8 tones', '标签（真实）· 8 种色调')}>
            {(['outline', 'solid', 'neutral', 'quiet', 'success', 'info', 'warning', 'danger'] as const).map(t => <Tag key={t} tone={t}>{t}</Tag>)}
          </Demo>
          <Demo label={tx('StatusChip · all statuses', '状态标签 · 全部状态')} wide>
            {statuses.map(s => <StatusChip key={s} status={s} label={statusLabel(s, tx)} count={s === 'needs-you' ? 3 : undefined} />)}
          </Demo>
          <Demo label={tx('StateDot (real) · dot / step', '状态点（真实）')}>
            {(['done', 'warning', 'error', 'idle', 'ongoing'] as const).map(s => <StateDot key={s} state={s} />)}
            {(['done', 'warning', 'error', 'idle'] as const).map(s => <StateDot key={`s-${s}`} state={s} appearance="step" size={14} />)}
          </Demo>
          <Demo label={tx('Avatars · human circle, agent rounded square', '头像 · 人为圆形，智能体为圆角方形')} wide>
            {([20, 24, 28, 32, 40, 56] as const).map(s => <span key={s} className={css.row}><Avatar kind="human" name="Mira Okafor" size={s} /><Avatar kind="agent" name="Atlas" size={s} /></span>)}
            <Avatar kind="human" name="林子墨" size={32} status="online" /><Avatar kind="agent" name="Ledger" size={32} status="running" /><Avatar kind="agent" name="Scout" size={32} status="needs-you" /><Avatar kind="human" name="Ola" size={32} status="offline" />
            <AvatarStack people={[...people, { kind: 'human', name: 'Zed Lee' }, { kind: 'agent', name: 'Nova' }]} max={4} />
          </Demo>
          <Demo label={tx('Progress', '进度')}>
            <div className={css.stack}><ProgressBar value={64} /><ProgressBar value={40} tone="agent" /><ProgressBar value={88} tone="success" /><ProgressBar value={92} tone="danger" /></div>
            <ProgressRing value={72} size={40}>72</ProgressRing><ProgressRing value={30} size={32} tone="agent" />
          </Demo>
        </div>
      </Section>

      <Section id="feedback" title={tx('Feedback and overlays', '反馈与浮层')}>
        <div className={css.demos}>
          <Demo label={tx('Notice · four tones', '提示条 · 四种色调')} wide>
            <div className={css.stack}>
              <Notice tone="info" title={tx('Agents are paused', '智能体已暂停')}>{tx('Resume them from the Residents page.', '请在常驻成员页面恢复。')}</Notice>
              <Notice tone="success">{tx('Your invite was sent.', '邀请已发送。')}</Notice>
              <Notice tone="warn" title={tx('Budget at 90%', '预算已用 90%')} action={<Button size="sm" variant="secondary">{tx('Raise limit', '提高上限')}</Button>}>{tx('Atlas will pause at 100%.', 'Atlas 将在达到 100% 时暂停。')}</Notice>
              <Notice tone="danger" title={tx('Sync failed', '同步失败')} action={<Button size="sm" variant="secondary">{tx('Retry', '重试')}</Button>}>{tx('The server did not respond. Your changes are kept locally.', '服务器无响应。你的修改已保留在本地。')}</Notice>
              <ConflictNotice onReload={() => undefined} onKeepMine={() => undefined} />
            </div>
          </Demo>
          <Demo label={tx('Empty state', '空状态')}>
            <EmptyState compact icon={<IconInbox size={20} />} title={tx('Nothing needs you', '没有待你处理的事项')} body={tx('When an agent needs a decision it will appear here.', '智能体需要你决策时会出现在这里。')} primary={<Button variant="primary" size="sm" icon={<IconPlus size={16} />}>{tx('Hire an agent', '招聘智能体')}</Button>} secondary={<Button variant="ghost" size="sm">{tx('Learn more', '了解更多')}</Button>} />
          </Demo>
          <Demo label={tx('Skeleton rows', '骨架行')}>
            <SkeletonRows rows={3} avatar />
            <Skeleton width={120} height={28} radius={8} />
          </Demo>
          <Demo label={tx('Toast · ds toast() stack (bottom right)', '轻提示 · toast()')}>
            <Button variant="secondary" size="sm" onClick={() => toast({ title: tx('Task moved to Done', '任务已移至已完成'), action: { label: tx('Undo', '撤销'), onClick: () => undefined }, tone: 'success' })}>{tx('Success + undo', '成功 + 撤销')}</Button>
            <Button variant="secondary" size="sm" onClick={() => toast({ title: tx('Budget at 90%', '预算已用 90%'), body: tx('Atlas will pause soon.', 'Atlas 即将暂停。'), tone: 'warn' })}>{tx('Warning', '警告')}</Button>
            <Button variant="secondary" size="sm" onClick={() => toast({ title: tx('Could not save', '无法保存'), body: tx('Check your connection and retry.', '请检查网络后重试。'), tone: 'danger' })}>{tx('Error (stays)', '错误（保留）')}</Button>
            <Button variant="secondary" size="sm" onClick={() => toast({ title: tx('New message from Atlas', 'Atlas 发来新消息'), tone: 'info' })}>{tx('Info', '信息')}</Button>
          </Demo>
          <Demo label={tx('Toast (real primitive, top centre)', '轻提示（真实原语）')}>
            <Button variant="secondary" size="sm" onClick={() => { setRealToast(n => n + 1) }}>{tx('Show banner', '显示横幅')}</Button>
            {realToast > 0 && <Toast key={realToast} text={tx('Copied to clipboard', '已复制到剪贴板')} tone="success" holdMs={2400} onDone={() => { setRealToast(0) }} actions={[{ label: tx('Undo', '撤销'), onClick: () => undefined }]} />}
          </Demo>
          <Demo label={tx('Dialog · confirm() · risk confirmation', '对话框 · 确认 · 风险确认')}>
            <Button variant="secondary" size="sm" onClick={() => { setDialog(true) }}>{tx('Dialog', '对话框')}</Button>
            <Button variant="secondary" size="sm" onClick={() => { void confirm({ title: tx('Archive this project?', '归档此项目？'), body: tx('You can restore it later from Archived.', '之后可在“已归档”中恢复。'), confirmLabel: tx('Archive', '归档'), cancelLabel: tx('Cancel', '取消') }) }}>confirm()</Button>
            <Button variant="danger" size="sm" onClick={() => { void confirm({ title: tx('Delete this Space?', '删除此空间？'), body: tx('All projects, agents and history are removed.', '所有项目、智能体与历史记录将被删除。'), confirmLabel: tx('Hold to delete', '长按删除'), tone: 'danger', holdToConfirm: true }) }}>{tx('Destructive', '破坏性')}</Button>
            <Button variant="secondary" size="sm" onClick={() => { setRisk(true) }}>RiskConfirmation</Button>
            <Button variant="secondary" size="sm" onClick={() => { setSheet(true) }}>Sheet</Button>
          </Demo>
          <Demo label={tx('Tooltip · hover card · menu', '提示 · 悬停卡 · 菜单')}>
            <Tooltip label={tx('Open command palette', '打开命令面板')} shortcutKeys={['⌘', 'K']}><Button variant="secondary" iconOnly icon={<IconSearch size={16} />} aria-label={tx('Search', '搜索')} /></Tooltip>
            <HoverCard anchor={<span><Avatar kind="agent" name="Atlas" size={28} /></span>} openDelayMs={150} variant="preview" content={<div style={{ padding: 12, minWidth: 220 }}><div className={css.row}><Avatar kind="agent" name="Atlas" size={40} /><div><strong>Atlas</strong><div className={css.swToken}>{tx('Research agent', '研究智能体')}</div></div></div><div style={{ marginTop: 8 }}><StatusChip status="running" label={tx('Running', '运行中')} /></div></div>} />
            <div ref={anchor} className={css.menuAnchor}>
              <Menu open={menu} onClose={() => { setMenu(false) }} onSelect={() => { setMenu(false) }} autoFocus anchor={<Button variant="secondary" onClick={() => { setMenu(m => !m) }} aria-haspopup="menu" aria-expanded={menu}>{tx('Actions', '操作')}</Button>}
                items={[{ id: 'edit', label: tx('Rename', '重命名'), icon: <IconEdit size={16} />, shortcut: { keys: ['R'] } }, { id: 'dup', label: tx('Duplicate', '复制'), icon: <IconChat size={16} />, shortcut: { keys: ['⌘', 'D'] } }, { type: 'separator', id: 's1' }, { type: 'label', id: 'l', text: tx('Danger zone', '危险操作') }, { id: 'arch', label: tx('Archive', '归档'), icon: <IconArchive size={16} /> }, { id: 'del', label: tx('Delete', '删除'), icon: <IconTrash size={16} />, danger: true }]} />
            </div>
          </Demo>
          <Demo label={tx('Keys', '快捷键')}>
            <Kbd>⌘</Kbd><Kbd>K</Kbd><ShortcutKeys keys={['⌘', 'Shift', 'P']} /><ShortcutKeys keys={['⌘', '+', 'K']} variant="tooltip" />
          </Demo>
        </div>
        <Dialog open={dialog} onClose={() => { setDialog(false) }} title={tx('Rename project', '重命名项目')} description={tx('Project names are visible to everyone in this Space.', '项目名称对此空间内所有人可见。')}
          footer={<><Button variant="secondary" onClick={() => { setDialog(false) }}>{tx('Cancel', '取消')}</Button><Button variant="primary" onClick={() => { setDialog(false) }}>{tx('Save', '保存')}</Button></>}>
          <Field label={tx('Name', '名称')}><TextInput defaultValue="Q4 launch" data-modal-autofocus /></Field>
        </Dialog>
        <Sheet open={sheet} onClose={() => { setSheet(false) }} title={tx('Task details', '任务详情')} subtitle="CL-214" footer={<><Button variant="secondary" onClick={() => { setSheet(false) }}>{tx('Close', '关闭')}</Button><Button variant="primary">{tx('Save', '保存')}</Button></>}>
          <div className={css.stack}>
            <Field label={tx('Title', '标题')}><TextInput defaultValue={tx('Draft the quarterly summary', '起草季度总结')} /></Field>
            <Field label={tx('Description', '描述')}><TextArea rows={5} /></Field>
            <Timeline items={[{ id: '1', title: tx('Created', '已创建'), meta: '09:12', status: 'done' }, { id: '2', title: tx('Assigned to Atlas', '已指派给 Atlas'), meta: '09:14', status: 'done' }, { id: '3', title: tx('Waiting for approval', '等待审批'), status: 'current' }, { id: '4', title: tx('Publish', '发布'), status: 'pending' }]} />
          </div>
        </Sheet>
        <RiskConfirmation open={risk} title={tx('Allow shell access?', '允许 Shell 访问？')} description={tx('This agent can run commands in your workspace.', '该智能体可在你的工作区运行命令。')} acknowledgeLabel={tx('I understand the risk', '我了解风险')} cancelLabel={tx('Cancel', '取消')} closeLabel={tx('Close', '关闭')} confirmLabel={tx('Allow', '允许')} acknowledged={ack} onAcknowledgedChange={setAck} onCancel={() => { setRisk(false); setAck(false) }} onConfirm={() => { setRisk(false); setAck(false) }} />
      </Section>

      <Section id="material" title={tx('Cards, bento and KPIs', '卡片、Bento 与 KPI')} note={tx('v5: no box around sections. Card is plain by default (no fill, border or shadow); tile is a borderless grid object with a hover fill; raised is for floating use only. KPIs are plain stats; charts and tables sit on the canvas.', 'v5：区块不再加框。Card 默认为纯分组（无填充、边框、阴影）；tile 是网格里的无边框对象，悬停有底色；raised 仅用于浮层。KPI 是纯数字，图表与表格直接放在画布上。')}>
        <div className={css.demos}>
          <Demo label="BentoGrid · BentoCell" wide>
            <div className={css.fill}>
              <BentoGrid>
                <BentoCell span={2} bare><KpiCard hero label={tx('Agent success rate', '智能体成功率')} value={98.2} decimals={1} unit="%" delta={{ text: '0.8 pt', tone: 'good', direction: 'up' }} comparison={tx('vs last week', '较上周')} chart={<Sparkline data={[4, 6, 5, 8, 7, 10, 9, 12, 11, 14]} width={320} height={56} />} /></BentoCell>
                <BentoCell bare><KpiCard label={tx('Open tasks', '未完成任务')} value={42} delta={{ text: '3', tone: 'bad', direction: 'up' }} comparison={tx('vs yesterday', '较昨日')} /></BentoCell>
                <BentoCell bare><KpiCard label={tx('Spend', '花费')} value={412} format={n => `$${Math.round(n)}`} delta={{ text: '8%', tone: 'neutral', direction: 'up' }} chart={<Sparkline data={[3, 4, 4, 6, 5, 7]} width={120} height={32} tone="neutral" />} /></BentoCell>
                <BentoCell span={2}>
                  <CardHeader title={tx('Needs you', '待你处理')} subtitle={tx('2 items waiting', '2 项等待')} actions={<Button size="sm" variant="ghost">{tx('Open inbox', '打开收件箱')}</Button>} />
                  <CardBody flush><ListRow leading={<Avatar kind="agent" name="Atlas" size={32} />} title={tx('Approve release notes', '批准发布说明')} subtitle="Atlas · 2m" trailing={<StatusChip status="needs-you" label={tx('Needs you', '待处理')} />} onClick={() => undefined} /><ListRow leading={<Avatar kind="human" name="林子墨" size={32} />} title={tx('Review budget', '审阅预算')} subtitle="林子墨 · 1h" trailing={<StatusChip status="running" label={tx('Running', '运行中')} />} onClick={() => undefined} /></CardBody>
                  <CardFooter><Button size="sm" variant="ghost">{tx('Dismiss all', '全部忽略')}</Button><Button size="sm" variant="primary">{tx('Approve all', '全部批准')}</Button></CardFooter>
                </BentoCell>
                <BentoCell span={2}>
                  <CardHeader title={tx('Team', '团队')} subtitle={tx('Humans and agents', '成员与智能体')} />
                  <CardBody><div className={css.row}><AvatarStack size={32} max={5} people={[{ kind: 'human', name: 'Mira Okafor' }, { kind: 'agent', name: 'Atlas' }, { kind: 'human', name: '林子墨' }, { kind: 'agent', name: 'Ledger' }, { kind: 'human', name: 'Noor Haddad' }, { kind: 'human', name: 'Sora Kim' }]} /><Stat value={6} unit={tx('members', '位成员')} /></div></CardBody>
                </BentoCell>
              </BentoGrid>
            </div>
          </Demo>
          <Demo label={tx('Card variants · plain, tile, raised', 'Card 变体 · plain、tile、raised')}>
            <Card padded={false}>{tx('plain', '纯分组')}</Card>
            <Card variant="tile" interactive onClick={() => undefined}>{tx('tile · hover me', 'tile · 悬停试试')}</Card>
            <Card variant="raised">{tx('raised · floating only', 'raised · 仅浮层')}</Card>
          </Demo>
          <Demo label={tx('Avatar sizes · presence · agents', '头像尺寸 · 在线状态 · 智能体')}>
            {([20, 24, 28, 32, 40, 56] as const).map(n => <Avatar key={n} kind="human" name="Mira Okafor" size={n} status={n === 32 ? 'online' : undefined} />)}
            {([28, 40] as const).map(n => <Avatar key={`a${n}`} kind="agent" name="Atlas" size={n} status="running" />)}
          </Demo>
        </div>
      </Section>

      <Section id="illustrations" title={tx('Illustrations and empty states', '插画与空状态')}>
        <div className={css.illGrid}>
          {illustrationVariants.map(v => <Card key={v} variant="tile" className={css.illCell}><Illustration variant={v} size={112} /><span className={css.swName}>{v}</span></Card>)}
        </div>
        <Card padded={false}><EmptyState illustration="inbox-zero" title={tx('Inbox zero', '收件箱已清空')} body={tx('Nothing needs you right now. Agents will ping you when something does.', '目前没有需要你处理的事项，有新情况智能体会通知你。')} primary={<Button variant="primary">{tx('Open planner', '打开规划')}</Button>} secondary={<Button variant="secondary">{tx('Browse agents', '浏览智能体')}</Button>} /></Card>
      </Section>

      <Section id="data" title={tx('Data and structure', '数据与结构')}>
        <div className={css.demos}>
          <Demo label={tx('Page header · breadcrumb · tabs', '页头 · 面包屑 · 标签')} wide>
            <div className={css.stack}>
              <PageHeader breadcrumb={[{ label: tx('Projects', '项目'), onClick: () => undefined }, { label: 'Q4 launch' }]} title={tx('Q4 launch', 'Q4 发布')} subtitle={tx('Ship the new onboarding and retire the legacy checklist.', '发布新的上手流程并下线旧清单。')} actions={<><Button variant="secondary" icon={<IconCalendar size={16} />}>{tx('Schedule', '排期')}</Button><Button variant="primary" icon={<IconPlus size={16} />}>{tx('New task', '新建任务')}</Button></>}
                tabs={<Tabs label={tx('Sections', '分区')} value={tab} onChange={setTab} items={[{ value: 'overview', label: tx('Overview', '概览') }, { value: 'tasks', label: tx('Tasks', '任务'), count: 12 }, { value: 'agents', label: tx('Agents', '智能体') }]} />} />
              <Breadcrumb items={[{ label: tx('Space', '空间'), onClick: () => undefined }, { label: tx('Org', '组织'), onClick: () => undefined }, { label: tx('Circles', '圈子') }]} />
            </div>
          </Demo>
          <Demo label={tx('Filter bar', '筛选栏')} wide>
            <FilterBar search={{ value: query, onChange: setQuery, placeholder: tx('Search tasks', '搜索任务') }} filters={[{ id: 'all', label: tx('All', '全部'), count: 12 }, { id: 'todo', label: tx('To do', '待办'), count: 5 }, { id: 'doing', label: tx('In progress', '进行中'), count: 4 }, { id: 'done', label: tx('Done', '完成'), count: 3 }]} value={filter} onChange={setFilter}
              views={{ label: tx('View', '视图'), value: view, onChange: setView, options: [{ value: 'list', label: tx('List', '列表') }, { value: 'board', label: tx('Board', '看板') }] }} primary={<Button variant="primary" icon={<IconPlus size={16} />}>{tx('New', '新建')}</Button>} />
          </Demo>
          <Demo label={tx('Stat strip · sparkline', '指标条 · 迷你图')} wide>
            <div className={css.fill}><StatStrip items={[
              { label: tx('Tasks done', '已完成任务'), value: '1,284', delta: { text: '+12%', tone: 'good', direction: 'up' }, spark: [3, 5, 4, 7, 6, 9, 11] },
              { label: tx('Agent spend', '智能体花费'), value: '$412', unit: tx('this month', '本月'), delta: { text: '+8%', tone: 'bad', direction: 'up' }, spark: [4, 4, 5, 6, 7, 7, 9] },
              { label: tx('Median review time', '平均审核时长'), value: '4.2', unit: tx('min', '分钟'), delta: { text: '-0.6', tone: 'good', direction: 'down' }, spark: [9, 8, 8, 6, 6, 5, 4] },
              { label: tx('Approvals waiting', '待审批'), value: '3', delta: { text: tx('same', '持平'), tone: 'neutral' } },
            ]} /></div>
            <Sparkline data={[2, 5, 3, 8, 6, 9, 7]} width={96} height={32} />
          </Demo>
          <Demo label={tx('Data table · selectable · rows clickable', '数据表 · 可选 · 行可点击')} wide>
            <div className={css.fill}><DataTable columns={columns} rows={people} selectable onRowClick={() => undefined} caption={tx('Members', '成员')} /></div>
          </Demo>
          <Demo label={tx('Data table · loading · empty', '数据表 · 加载 · 空')} wide>
            <div className={css.fill}><DataTable columns={columns} rows={[]} loading /></div>
            <div className={css.fill}><DataTable columns={columns} rows={[]} empty={<EmptyState compact icon={<IconSearch size={20} />} title={tx('No members match', '没有匹配的成员')} body={tx('Try a different filter.', '试试其他筛选条件。')} />} /></div>
          </Demo>
          <Demo label={tx('List rows', '列表行')}>
            <div className={css.fill}>
              {people.slice(0, 3).map(p => <ListRow key={p.id} selected={p.id === 'p2'} onClick={() => undefined} leading={<Avatar kind={p.kind} name={p.name} />} title={p.name} subtitle={p.role} trailing={<StatusChip status={p.status} label={statusLabel(p.status, tx)} />} />)}
              <ListRow leading={<IconBell size={16} />} title={tx('Notifications', '通知')} trailing={<Switch hideLabel label={tx('Notifications', '通知')} checked onChange={() => undefined} />} />
            </div>
          </Demo>
          <Demo label={tx('Stepper · timeline', '步骤条 · 时间线')}>
            <div className={css.stack}>
              <Stepper current={1} steps={[{ id: 'a', label: tx('Details', '基本信息') }, { id: 'b', label: tx('Budget', '预算') }, { id: 'c', label: tx('Review', '审阅') }]} />
              <Stepper orientation="vertical" current={1} steps={[{ id: 'a', label: tx('Requisition', '需求单'), description: tx('Submitted', '已提交') }, { id: 'b', label: tx('Probation', '试用期'), description: tx('Day 12 of 30', '第 12 天 / 共 30 天') }, { id: 'c', label: tx('Confirmed', '转正') }]} />
              <Timeline items={[{ id: '1', title: tx('Hired', '已入职'), meta: tx('Mon', '周一'), status: 'done' }, { id: '2', title: tx('Probation review', '试用期评审'), status: 'current' }, { id: '3', title: tx('Confirmation', '转正'), status: 'pending' }, { id: '4', title: tx('Handover failed', '交接失败'), status: 'failed', body: tx('Access not revoked.', '访问权限未撤销。') }]} />
            </div>
          </Demo>
          <Demo label={tx('Board column · card', '看板列 · 卡片')} wide>
            <div className={css.boardRow}>
              <BoardColumn title={tx('To do', '待办')} count={2} limit={3}>
                <BoardCard title={tx('Draft the quarterly summary for the board with revenue and headcount trends', '为董事会起草季度总结，包含收入与人员趋势')} tags={<><Tag tone="info">{tx('Report', '报告')}</Tag><Tag tone="neutral">Q4</Tag></>} assignees={[{ kind: 'agent', name: 'Atlas' }]} due={tx('Nov 24', '11月24日')} onClick={() => { setSelected('b1') }} selected={selected === 'b1'} />
                <BoardCard title={tx('Review vendor contract', '审阅供应商合同')} assignees={[{ kind: 'human', name: 'Mira Okafor' }, { kind: 'agent', name: 'Ledger' }]} due={tx('Nov 20', '11月20日')} onClick={() => { setSelected('b2') }} selected={selected === 'b2'} />
              </BoardColumn>
              <BoardColumn title={tx('In progress', '进行中')} count={4} limit={3}>
                <BoardCard title={tx('Reconcile October invoices', '核对十月发票')} tags={<Tag tone="warning">{tx('Needs you', '待你处理')}</Tag>} assignees={[{ kind: 'agent', name: 'Ledger' }]} dragging />
              </BoardColumn>
              <BoardColumn title={tx('Done', '完成')} count={0} footer={<Button variant="ghost" size="sm" icon={<IconPlus size={14} />}>{tx('Add task', '添加任务')}</Button>} />
            </div>
          </Demo>
          <Demo label={tx('Disclosure row (real) · path label (real)', '折叠行（真实）· 路径标签（真实）')}>
            <div className={css.stack}>
              <DisclosureRow icon={<IconSearch size={14} />} title={tx('Searched the web', '已搜索网页')} open={disc} expandable onToggle={() => { setDisc(d => !d) }} expandOnRowClick>
                <Card padded><span className={css.swToken}>{tx('3 sources', '3 个来源')}</span></Card>
              </DisclosureRow>
              <DisclosureRow icon={<StateDot state="ongoing" />} title={tx('Running tests', '运行测试')} open={false} expandable={false} onToggle={() => undefined} running />
              <PathLabel path="packages/client/ui-primitives/src/Button.module.css" />
            </div>
          </Demo>
          <Card padded><div className={css.swToken}>Card · {tx('surface with hairline', '带发丝线的表面')}</div></Card>
        </div>
      </Section>
    </div>
  )
}

function statusLabel(s: Status, tx: (en: string, zh: string) => string): string {
  const map: Record<Status, [string, string]> = {
    queued: ['Queued', '排队中'], running: ['Running', '运行中'], 'needs-you': ['Needs you', '待你处理'], done: ['Done', '已完成'], failed: ['Failed', '失败'],
    paused: ['Paused', '已暂停'], probation: ['Probation', '试用期'], offboarding: ['Offboarding', '离职中'], draft: ['Draft', '草稿'], archived: ['Archived', '已归档'],
  }
  return tx(...map[s])
}

const screenFiles = {
  change: ['packages/client/ui-theme/src/styles/design-platform.css', 'packages/client/ui-theme/src/styles/base.css', 'packages/client/ui-theme/src/styles/gradient-shadow-text.css', 'packages/client/ui-primitives/src/*.module.css'],
  add: ['packages/client/ui-theme/src/styles/fonts.css', 'packages/client/ui-primitives/src/{Avatar,StatusChip,EmptyState,Skeleton,Notice,DataTable,Stats,Overlay,Field,Combobox,Layout,Tabs,Controls,Flow}.tsx'],
}

/** Registrable screen definition (`registerScreen`). `title` is an i18n key in the `system` namespace. */
export const catalogScreen = {
  id: 'system.catalog', route: '/system/catalog', area: 'system' as const, title: 'system.catalog.title', component: Catalog,
  meta: { flows: [] as string[], package: 'ui-primitives', slot: 'lab#system', files: screenFiles, remotes: [] as string[], status: 'live' as const, i18nNs: 'system', notes: 'Design-system reference; not shipped in the product.' },
}
