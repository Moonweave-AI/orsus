/* Components: catalog mirroring packages/client/ui-primitives, plus the object components used by the screens. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui;
  var S = SC.strings('cm', {
    zh: {
      title: '组件', lead: '每个控件的高度、圆角和状态都与 packages/client/ui-primitives 一致。下方的组件都是可操作的真实元素；每一项右侧写明对应的 Orsus 原语。',
      grpPrim: '控件', grpObj: '对象组件', primitive: 'Orsus 原语',
      button: '按钮', buttonNote: 'variant：primary、ghost、outline、toolbar。md 为 H36 / R12，sm 为 H28 / R8。强调色按钮每个视图最多一个。',
      tag: '标签', tagNote: '只读胶囊，11px。语气只表示状态：成功、进行中、警告、错误。',
      pill: '胶囊', pillNote: '视图切换与筛选，H24。选中时用一级底色，不用边框。',
      segc: '分段控件', segcNote: '外层 R12，内缩 4px，分段 R8，一个滑动指示条。',
      segt: '分段标签', segtNote: 'appearance="line"：下划线标签，选中项在下方显示 2px 强调线。',
      sw: '开关', swNote: '36×20。关闭时滑块始终为浅色，开启时底色为强调色。',
      cb: '复选框', cbNote: '16px，R4，必须带标签文字。',
      input: '输入框', inputNote: 'H36 / R12，0.5px 描边，焦点时 1.5px 强调色描边。占位符使用三级文字色。',
      menu: '菜单', menuNote: '外层 R16，内边距 4px，行 R12，只用 elevation，不加边框。',
      modal: '对话框', modalNote: 'R28 的居中对话框，背景是半透明深色遮罩，不模糊。',
      toast: 'Toast', toastNote: '短暂提示，深色底。操作按钮最多一个。',
      tip: '提示', tipNote: '悬停或键盘焦点出现，可带快捷键。',
      dot: '状态点', dotNote: '10px 槽位：完成、警告、错误、空闲，以及进行中加载环。只有颜色，名称由使用处提供。',
      disc: '折叠行', discNote: '24px，标题三级文字色，悬停变二级；展开后显示内容。',
      av: '头像', avNote: '人是圆形，智能体是圆角方形，Space 是浅底圆角方形。在线状态是右下角 8px 点。',
      rows: '行列表', rowsNote: '唯一的列表样式：发丝线分隔、悬停有一级底色。不为每一项做卡片。',
      facts: '数据条', factsNote: '统计并排显示，之间只有发丝线。数字 20px，单位保持三级文字色。',
      kv: '属性列表', kvNote: '两列，无边框。',
      notice: '提示条', noticeNote: '浅色底，前缀状态图标，无边框。用于页面内的状态说明。',
      well: '底色区', wellNote: '一个区域最多一个。里面只放用发丝线分隔的行。',
      send: '发送', save: '保存', cancel: '取消', del: '删除', retry: '重试', approve: '批准', newTask: '新建任务',
      tOk: '已完成', tInfo: '进行中', tWarn: '待审批', tBad: '已逾期', tPlain: '草稿', tOut: '外部', tQuiet: '静默',
      all: '全部', mine: '我的', agents: '智能体', day: '日', week: '周', month: '月', list: '列表', board: '看板', overview: '概览', activity: '动态', files: '文件',
      sw1: '自动批准低风险操作', sw2: '每日摘要邮件', sw3: '实验功能', cb1: '记住这个选择', cb2: '同时通知负责人', cb3: '已锁定',
      ph: '搜索任务、智能体…', phv: 'Atlas 发布', errMsg: '名称不能为空', labelName: '名称',
      m1: '重命名', m2: '移到项目…', m3: '复制链接', m4: '归档', m5: '删除',
      dlgTitle: '归档 Atlas 发布？', dlgDesc: '归档后智能体会停止相关任务，之后可以恢复。', dlgOpen: '打开对话框', toastOpen: '显示 Toast', toastTitle: '已保存', toastDesc: '更改已同步到所有设备。', toastAct: '撤销',
      tipText: '收起侧栏', dDone: '完成', dWarn: '警告', dErr: '错误', dIdle: '空闲', dRun: '进行中',
      dr1: '读取 12 个文件', dr1c: 'src/orders.ts、src/refund.ts 等，共 12 个文件，耗时 1.4 秒。', dr2: '运行测试',
      av1: '林知夏', av2: '小析', av3: '月织科技', online: '在线', running: '运行中', paused: '已暂停',
      r1: '核对版本说明', r1s: '小析 · 10:30', r2: '更新文档', r2s: '阿澜 · 14:00', r3: '通知客户成功', r3s: '林知夏 · 周五',
      f1: '本周完成', f2: '待审批', f3: '预算使用', f4: '在线智能体', k1: '负责人', k2: '截止', k3: '预算', k4: '状态',
      nNote: '3 个智能体正在等待你的审批。', nWarn: '预算已使用 90%，超出后任务会暂停。', nBad: '同步失败：网络不可用。', nOk: '本周计划已全部完成。',
      wellT: '连接的账号', w1: '邮箱', w1v: 'lin@moonloom.example', w2: '日历', w2v: '已连接'
    },
    en: {
      title: 'Components', lead: 'Heights, radii and states match packages/client/ui-primitives. Everything below is a live element; the right-hand note names the Orsus primitive each one maps to.',
      grpPrim: 'Controls', grpObj: 'Object components', primitive: 'Orsus primitive',
      button: 'Button', buttonNote: 'variant: primary, ghost, outline, toolbar. md is H36 / R12, sm is H28 / R8. At most one accent button per view.',
      tag: 'Tag', tagNote: 'Read-only capsule, 11px. Tones only mean status: success, in progress, warning, error.',
      pill: 'Pill', pillNote: 'View switcher and filter, H24. Selected uses the tonal step, not a border.',
      segc: 'SegmentedControl', segcNote: 'Outer R12, 4px inset, R8 segments, one sliding indicator.',
      segt: 'SegmentedTabs', segtNote: 'appearance="line": underline tabs with a 2px accent line under the selected tab.',
      sw: 'Switch', swNote: '36×20. The off thumb stays light in both themes; the on track is the accent.',
      cb: 'Checkbox', cbNote: '16px, R4, always with label text.',
      input: 'Input', inputNote: 'H36 / R12, 0.5px stroke, 1.5px accent stroke on focus. Placeholder uses tertiary text.',
      menu: 'Menu', menuNote: 'Outer R16, 4px padding, R12 rows, elevation only and no border.',
      modal: 'Modal', modalNote: 'Centered R28 dialog over a translucent dark mask, no blur.',
      toast: 'Toast', toastNote: 'Transient message on a dark fill. At most one action button.',
      tip: 'Tooltip', tipNote: 'Appears on hover or keyboard focus; may carry a shortcut.',
      dot: 'StateDot', dotNote: '10px slot: done, warning, error, idle, plus the ongoing loader. Color only; the render site supplies the name.',
      disc: 'DisclosureRow', discNote: '24px, tertiary title that turns secondary on hover; shows content when expanded.',
      av: 'Avatar', avNote: 'People are circles, agents rounded squares, Spaces rounded squares on a tonal fill. Presence is an 8px dot at the bottom right.',
      rows: 'Rows', rowsNote: 'The only list pattern: hairline separators and a tonal hover. No card per item.',
      facts: 'Facts', factsNote: 'Stats side by side, separated by hairlines only. Numbers are 20px; units stay tertiary.',
      kv: 'Key-value', kvNote: 'Two columns, no borders.',
      notice: 'Notice', noticeNote: 'Tinted strip with a leading status glyph, no border. For in-page status.',
      well: 'Well', wellNote: 'At most one per region. Holds only hairline-separated rows.',
      send: 'Send', save: 'Save', cancel: 'Cancel', del: 'Delete', retry: 'Retry', approve: 'Approve', newTask: 'New task',
      tOk: 'Done', tInfo: 'In progress', tWarn: 'Needs approval', tBad: 'Overdue', tPlain: 'Draft', tOut: 'External', tQuiet: 'Quiet',
      all: 'All', mine: 'Mine', agents: 'Agents', day: 'Day', week: 'Week', month: 'Month', list: 'List', board: 'Board', overview: 'Overview', activity: 'Activity', files: 'Files',
      sw1: 'Auto-approve low-risk actions', sw2: 'Daily digest email', sw3: 'Experimental features', cb1: 'Remember this choice', cb2: 'Also notify the owner', cb3: 'Locked',
      ph: 'Search tasks, agents…', phv: 'Atlas launch', errMsg: 'Name is required', labelName: 'Name',
      m1: 'Rename', m2: 'Move to project…', m3: 'Copy link', m4: 'Archive', m5: 'Delete',
      dlgTitle: 'Archive Atlas launch?', dlgDesc: 'Agents stop working on its tasks. You can restore it later.', dlgOpen: 'Open dialog', toastOpen: 'Show toast', toastTitle: 'Saved', toastDesc: 'Changes synced to all devices.', toastAct: 'Undo',
      tipText: 'Collapse sidebar', dDone: 'Done', dWarn: 'Warning', dErr: 'Error', dIdle: 'Idle', dRun: 'Ongoing',
      dr1: 'Read 12 files', dr1c: 'src/orders.ts, src/refund.ts and 10 more, 1.4 seconds.', dr2: 'Ran tests',
      av1: 'Lin Zhixia', av2: 'Xiaoxi', av3: 'Moonloom Labs', online: 'Online', running: 'Running', paused: 'Paused',
      r1: 'Verify release notes', r1s: 'Xiaoxi · 10:30', r2: 'Update docs', r2s: 'Alan · 14:00', r3: 'Notify customer success', r3s: 'Lin Zhixia · Fri',
      f1: 'Done this week', f2: 'Needs approval', f3: 'Budget used', f4: 'Agents online', k1: 'Owner', k2: 'Due', k3: 'Budget', k4: 'Status',
      nNote: '3 agents are waiting for your approval.', nWarn: 'Budget is 90% used; tasks pause when it runs out.', nBad: 'Sync failed: network unavailable.', nOk: 'This week\'s plan is complete.',
      wellT: 'Connected accounts', w1: 'Mail', w1v: 'lin@moonloom.example', w2: 'Calendar', w2v: 'Connected'
    }
  });

  SC.css('components',
    '.cm{display:grid;grid-template-columns:200px minmax(0,1fr);gap:16px 40px;padding:28px 0;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}' +
    '.cm__t{font-size:14px;line-height:22px;font-weight:500}.cm__p{font-family:var(--ds-font-family-code);font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);margin:2px 0 8px}.cm__n{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);max-width:30ch}' +
    '.cm__d{min-width:0;display:flex;flex-direction:column;gap:16px}' +
    '.cm__r{display:grid;grid-template-columns:96px minmax(0,1fr);gap:12px;align-items:center}.cm__r>small{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}.cm__r>div{display:flex;gap:8px;flex-wrap:wrap;align-items:center;min-width:0}' +
    '.is-hover.btn--outline,.is-hover.btn--ghost{background:var(--dsw-alias-interactive-bg-hover)}.is-hover.btn--primary{background:var(--dsw-alias-button-primary-hover)}.is-focus{outline:var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);outline-offset:2px}' +
    '.st-menu{position:static!important;translate:none!important;width:220px}.st-modal{position:static!important;translate:none!important;width:min(420px,100%)}.st-toast{width:max-content;max-width:100%}.st-tip{display:inline-flex;gap:8px;align-items:center}.st-tip .kbd{background:var(--dsw-alias-tooltip-key-bg);color:inherit}' +
    '.spin{animation:cmspin 1s linear infinite}@keyframes cmspin{to{transform:rotate(360deg)}}' +
    '.dr{width:100%;max-width:420px}.dr__h{display:flex;align-items:center;gap:6px;height:24px;border:0;background:transparent;padding:0;color:var(--dsw-alias-label-tertiary);font-size:13px;cursor:pointer;width:100%;text-align:left}.dr__h:hover{color:var(--dsw-alias-label-secondary)}.dr__h .ic{color:currentColor;transition:transform var(--ds-transition-duration-fast)}.dr__h[aria-expanded=true] .ic{transform:rotate(90deg)}.dr__c{padding:2px 0 8px 20px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}.dr__c[hidden]{display:none}' +
    '.cm .rows,.cm .well,.cm .kv,.cm .notice{max-width:520px;width:100%}.cm .notice{box-sizing:border-box}' +
    '.is-err{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-state-error-primary)!important}.cm-err{font-size:12px;color:var(--dsw-alias-state-error-primary)}' +
    '@media(max-width:820px){.cm{grid-template-columns:minmax(0,1fr)}.cm__n{max-width:none}.cm__r{grid-template-columns:minmax(0,1fr);gap:4px}}');

  function r(label, html) { return '<div class="cm__r"><small>' + esc(label) + '</small><div>' + html + '</div></div>'; }
  function blk(key, prim, demos) { return '<section class="cm" id="cm-' + key + '"><div><div class="cm__t">' + esc(S(key)) + '</div><div class="cm__p">' + esc(prim) + '</div><p class="cm__n">' + esc(S(key + 'Note')) + '</p></div><div class="cm__d">' + demos + '</div></section>'; }
  function btn(cls, label, extra) { return '<button class="btn ' + cls + '" type="button"' + (extra || '') + '>' + label + '</button>'; }
  function seg(items, sel, cls) { return '<div class="seg" role="tablist">' + items.map(function (x, i) { return '<button type="button" role="tab" aria-selected="' + (i === sel) + '">' + esc(x) + '</button>'; }).join('') + '</div>'; }
  function tabs(items, sel) { return '<div class="tabs" role="tablist">' + items.map(function (x, i) { return '<button type="button" role="tab" aria-selected="' + (i === sel) + '">' + esc(x) + '</button>'; }).join('') + '</div>'; }
  function sw(on, label, dis) { return '<label class="hstack gap-2" style="cursor:pointer"><button class="switch" type="button" role="switch" aria-checked="' + on + '" aria-label="' + esc(label) + '"' + (dis ? ' disabled style="opacity:.5;cursor:not-allowed"' : '') + '></button><span class="t-dense">' + esc(label) + '</span></label>'; }
  function cb(on, label, dis) { return '<label class="hstack gap-2" style="cursor:pointer' + (dis ? ';opacity:.5' : '') + '"><span class="check" role="checkbox" aria-checked="' + on + '" tabindex="0"' + (dis ? ' data-dis="1"' : '') + '>' + (on ? I('check', 12, 'ic--ink') : '') + '</span><span class="t-dense">' + esc(label) + '</span></label>'; }

  function build() {
    var h = '<div class="page-head"><div><h1 class="t-display">' + esc(S('title')) + '</h1><p class="sc-lead" style="margin-top:8px">' + esc(S('lead')) + '</p></div></div>';
    var lb = function (k) { return SC.L({ primary: '主按钮', accent: '强调', outline: '描边', ghost: '幽灵', danger: '危险', md: 'md', sm: 'sm', icon: '仅图标', sizes: '尺寸', variants: '变体', status: '状态', multi: '多选', off: '禁用' }[k], { primary: 'Primary', accent: 'Accent', outline: 'Outline', ghost: 'Ghost', danger: 'Danger', md: 'md', sm: 'sm', icon: 'Icon only', sizes: 'Sizes', variants: 'Variants', status: 'Status', multi: 'Multi', off: 'Disabled' }[k]); };
    var st = function (k) { return SC.L({ def: '默认', hover: '悬停', focus: '键盘焦点', off: '禁用', on: '选中', err: '错误', load: '加载中' }[k], { def: 'Default', hover: 'Hover', focus: 'Keyboard focus', off: 'Disabled', on: 'Selected', err: 'Error', load: 'Loading' }[k]); };
    h += '<div class="sc-sub" style="margin-top:8px">' + esc(S('grpPrim')) + '</div>';
    h += blk('button', 'Button', r(lb('variants'), btn('btn--primary', esc(S('save'))) + btn('btn--accent', I('rocket') + esc(SC.L('开始执行', 'Start run'))) + btn('btn--outline', esc(S('cancel'))) + btn('btn--ghost', esc(S('retry'))) + btn('btn--danger', I('trash') + esc(S('del')))) +
      r(lb('sizes'), btn('btn--primary', 'md · 36') + btn('btn--primary btn--sm', 'sm · 28') + '<button class="iconbtn iconbtn--md" type="button" aria-label="More">' + I('more') + '</button><button class="iconbtn" type="button" aria-label="More">' + I('more') + '</button>') +
      r(st('hover'), btn('btn--primary is-hover', esc(S('save'))) + btn('btn--outline is-hover', esc(S('cancel'))) + btn('btn--ghost is-hover', esc(S('retry')))) +
      r(st('focus'), btn('btn--outline is-focus', esc(S('cancel'))) + btn('btn--primary is-focus', esc(S('save')))) +
      r(st('off'), btn('btn--primary', esc(S('save')), ' disabled') + btn('btn--outline', esc(S('cancel')), ' disabled')) +
      r(st('load'), btn('btn--primary', I('refresh', 16, 'spin') + esc(SC.L('保存中…', 'Saving…')), ' aria-busy="true"')));
    h += blk('tag', 'Tag', r(lb('variants'), U.badge(S('tOk'), 'ok') + U.badge(S('tInfo'), 'info') + U.badge(S('tWarn'), 'warn') + U.badge(S('tBad'), 'bad') + U.badge(S('tPlain')) + U.badge(S('tOut'), 'outline') + U.badge(S('tQuiet'), 'quiet')) + r('+ dot', U.badge(S('tInfo'), 'info', { dot: true }) + U.badge(S('tWarn'), 'warn', { dot: true })));
    h += blk('pill', 'Pill', r(st('def'), '<button class="pill is-active" type="button" aria-pressed="true">' + esc(S('all')) + '</button><button class="pill" type="button" aria-pressed="false">' + esc(S('mine')) + '</button><button class="pill" type="button" aria-pressed="false">' + esc(S('agents')) + '</button>'));
    h += blk('segc', 'SegmentedControl', r(lb('md'), seg([S('day'), S('week'), S('month')], 1)) + r('icons', '<div class="seg"><button type="button" aria-pressed="true" aria-label="List">' + I('list') + '</button><button type="button" aria-pressed="false" aria-label="Board">' + I('kanban') + '</button></div>'));
    h += blk('segt', 'SegmentedTabs · appearance="line"', '<div style="max-width:420px">' + tabs([S('overview'), S('activity'), S('files')], 0) + '</div>');
    h += blk('sw', 'Switch', r(st('def'), sw(true, S('sw1')) + sw(false, S('sw2'))) + r(st('off'), sw(true, S('sw3'), true)));
    h += blk('cb', 'Checkbox', r(st('def'), cb(true, S('cb1')) + cb(false, S('cb2'))) + r(st('off'), cb(true, S('cb3'), true)));
    h += blk('input', 'Input', '<div class="stack gap-3" style="max-width:360px"><input class="input" placeholder="' + esc(S('ph')) + '">' + '<input class="input" value="' + esc(S('phv')) + '">' + '<div class="field"><label>' + esc(S('labelName')) + '</label><input class="input is-err" value=""><span class="cm-err">' + esc(S('errMsg')) + '</span></div><input class="input" value="' + esc(S('phv')) + '" disabled style="opacity:.5"></div>');
    h += blk('menu', 'Menu · MenuItemButton', '<div class="menu st-menu" data-menu-material>' + [['edit', 'm1'], ['folder', 'm2'], ['link', 'm3'], ['archive', 'm4']].map(function (x) { return '<div class="menu__item">' + I(x[0]) + '<span>' + esc(S(x[1])) + '</span></div>'; }).join('') + '<div class="hr" style="margin:4px 8px"></div><div class="menu__item" style="color:var(--dsw-alias-state-error-primary)">' + I('trash', 16, 'ic--ink') + '<span>' + esc(S('m5')) + '</span></div></div>');
    h += blk('modal', 'Modal', '<div class="modal st-modal"><div class="modal__head"><h3 class="modal__title">' + esc(S('dlgTitle')) + '</h3><p class="modal__desc">' + esc(S('dlgDesc')) + '</p></div><div class="modal__foot">' + btn('btn--outline', esc(S('cancel'))) + btn('btn--danger-solid', esc(S('m4'))) + '</div></div><div>' + btn('btn--outline btn--sm', esc(S('dlgOpen')), ' data-open="dialog"') + '</div>');
    h += blk('toast', 'Toast', '<div class="toast st-toast"><i class="dot dot--ok"></i><div class="toast__body"><div class="toast__title">' + esc(S('toastTitle')) + '</div><div class="toast__desc">' + esc(S('toastDesc')) + '</div></div><button class="btn btn--sm toast__act" type="button">' + esc(S('toastAct')) + '</button></div><div>' + btn('btn--outline btn--sm', esc(S('toastOpen')), ' data-open="toast"') + '</div>');
    h += blk('tip', 'Tooltip', '<span class="tip st-tip">' + esc(S('tipText')) + ' ' + U.kbd('⌘ B') + '</span>');
    h += blk('dot', 'StateDot', '<div class="hstack gap-5 wrap"><span class="hstack gap-2"><i class="dot dot--ok"></i>' + esc(S('dDone')) + '</span><span class="hstack gap-2"><i class="dot dot--warn"></i>' + esc(S('dWarn')) + '</span><span class="hstack gap-2"><i class="dot dot--bad"></i>' + esc(S('dErr')) + '</span><span class="hstack gap-2"><i class="dot"></i>' + esc(S('dIdle')) + '</span><span class="hstack gap-2">' + I('refresh', 14, 'spin') + esc(S('dRun')) + '</span></div>');
    h += blk('disc', 'DisclosureRow', '<div class="dr"><button class="dr__h" type="button" aria-expanded="true">' + I('chevron-right', 14) + '<span>' + esc(S('dr1')) + '</span></button><div class="dr__c">' + esc(S('dr1c')) + '</div><button class="dr__h" type="button" aria-expanded="false">' + I('chevron-right', 14) + '<span>' + esc(S('dr2')) + '</span></button><div class="dr__c" hidden>' + esc(SC.L('42 项通过，0 项失败。', '42 passed, 0 failed.')) + '</div></div>');
    h += '<div class="sc-sub" style="margin-top:32px">' + esc(S('grpObj')) + '</div>';
    h += blk('av', 'avatar · .av', r(SC.L('人', 'People'), U.avatar(S('av1'), { size: 'xs' }) + U.avatar(S('av1')) + U.avatar(S('av1'), { size: 'lg' }) + U.avatar(S('av1'), { size: 'xl' })) + r(SC.L('智能体', 'Agents'), U.avatar(S('av2'), { agent: true, size: 'xs' }) + U.avatar(S('av2'), { agent: true }) + U.avatar(S('av2'), { agent: true, size: 'lg' }) + U.avatar(S('av2'), { agent: true, size: 'xl' })) + r('Space', U.avatar(S('av3'), { space: true, size: 'xs' }) + U.avatar(S('av3'), { space: true }) + U.avatar(S('av3'), { space: true, size: 'lg' })) + r(st('def') + ' · presence', U.avatar(S('av1'), { presence: 'online', size: 'lg' }) + U.avatar(S('av2'), { agent: true, presence: 'running', size: 'lg' }) + U.avatar(S('av2'), { agent: true, presence: 'paused', size: 'lg' }) + U.avatars([{ name: S('av1') }, { name: S('av2'), agent: true }, { name: 'Alan', agent: true }, { name: 'Sam' }, { name: 'Wei' }], 3)));
    h += blk('rows', '.rows / .row', '<div class="rows">' + [['doing', 'r1', 'r1s'], ['todo', 'r2', 'r2s'], ['review', 'r3', 'r3s']].map(function (x, i) { return '<button class="row" type="button"' + (i === 0 ? ' aria-selected="true"' : '') + '>' + U.status(x[0]) + '<span class="row__main"><span class="row__title">' + esc(S(x[1])) + '</span><span class="row__sub">' + esc(S(x[2])) + '</span></span><span class="row__meta">' + U.pri(3 - i) + '<span>' + ['10:30', '14:00', 'Fri'][i] + '</span></span></button>'; }).join('') + '</div>');
    h += blk('facts', '.facts / .fact', '<div class="facts"><div class="fact"><div class="fact__v">18<small> / 24</small></div><div class="fact__k">' + esc(S('f1')) + '</div></div><div class="fact"><div class="fact__v">3</div><div class="fact__k">' + esc(S('f2')) + '</div></div><div class="fact"><div class="fact__v">72<small>%</small></div><div class="fact__k">' + esc(S('f3')) + '</div></div><div class="fact"><div class="fact__v">5</div><div class="fact__k">' + esc(S('f4')) + '</div></div></div>');
    h += blk('kv', '.kv', '<dl class="kv"><dt>' + esc(S('k1')) + '</dt><dd class="hstack gap-2">' + U.avatar(S('av1'), { size: 'xs' }) + esc(S('av1')) + '</dd><dt>' + esc(S('k2')) + '</dt><dd class="num">2026-11-08</dd><dt>' + esc(S('k3')) + '</dt><dd class="num">¥ 12,000</dd><dt>' + esc(S('k4')) + '</dt><dd>' + U.badge(S('tInfo'), 'info') + '</dd></dl>');
    h += blk('notice', '.notice', '<div class="stack gap-2" style="max-width:520px"><div class="notice">' + I('info') + '<div>' + esc(S('nNote')) + '</div></div><div class="notice notice--warn">' + I('alert-triangle') + '<div>' + esc(S('nWarn')) + '</div></div><div class="notice notice--bad">' + I('alert-circle') + '<div>' + esc(S('nBad')) + '</div></div><div class="notice notice--ok">' + I('check-circle') + '<div>' + esc(S('nOk')) + '</div></div></div>');
    h += blk('well', '.well', '<div class="well"><div class="t-meta">' + esc(S('wellT')) + '</div><div class="row">' + I('mail') + '<span class="row__main"><span class="row__title">' + esc(S('w1')) + '</span><span class="row__sub">' + esc(S('w1v')) + '</span></span>' + U.badge(S('w2v'), 'ok') + '</div><div class="row">' + I('calendar') + '<span class="row__main"><span class="row__title">' + esc(S('w2')) + '</span></span>' + U.badge(S('w2v'), 'ok') + '</div></div>');
    return h;
  }

  SC.register({
    id: 'components', group: 'guide', icon: 'grid', wide: true, title: { zh: '组件', en: 'Components' }, keywords: 'button tag pill segmented switch checkbox input menu modal toast tooltip avatar rows facts',
    render: function (el) {
      el.innerHTML = build();
      el.addEventListener('click', function (e) {
        var t = e.target, b;
        if ((b = t.closest('.switch'))) { if (!b.disabled) b.setAttribute('aria-checked', b.getAttribute('aria-checked') !== 'true'); return; }
        if ((b = t.closest('.check'))) { if (b.dataset.dis) return; var on = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', on); b.innerHTML = on ? I('check', 12, 'ic--ink') : ''; return; }
        if ((b = t.closest('.seg > button, .tabs > button'))) { var grp = b.parentNode, attr = b.hasAttribute('role') ? 'aria-selected' : 'aria-pressed'; [].forEach.call(grp.children, function (x) { x.setAttribute(attr, x === b); }); return; }
        if ((b = t.closest('.pill'))) { [].forEach.call(b.parentNode.children, function (x) { x.setAttribute('aria-pressed', x === b); x.classList.toggle('is-active', x === b); }); return; }
        if ((b = t.closest('.dr__h'))) { var ex = b.getAttribute('aria-expanded') !== 'true'; b.setAttribute('aria-expanded', ex); b.nextElementSibling.hidden = !ex; return; }
        if ((b = t.closest('[data-open]'))) {
          if (b.dataset.open === 'dialog') SC.dialog({ title: S('dlgTitle'), desc: S('dlgDesc'), actions: [{ label: S('cancel'), value: false, tone: 'secondary' }, { label: S('m4'), value: true, tone: 'danger' }] });
          else SC.toast({ title: S('toastTitle'), desc: S('toastDesc'), tone: 'ok', action: { label: S('toastAct') } });
        }
      });
    }
  });
})();
