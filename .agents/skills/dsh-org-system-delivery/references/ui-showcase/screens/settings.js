/* Settings: two-column page. Plain nav rows on the left; each group on the right is one .well of .row entries.
   Appearance drives the shell state (theme, density, language, per-Space accent preset on body[data-accent]) and shows a live preview as page content.
   Keyboard: the nav is a vertical tablist (Up/Down); the shortcut recorder captures the next key combination. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('st', {
    zh: {
      title: '设置', saved: '已自动保存', saving: '正在保存…', s_account: '账户', s_look: '外观', s_model: '模型与预算', s_auto: '自主程度', s_notif: '通知', s_keys: '快捷键', s_priv: '隐私与记忆', s_plug: '插件',
      accT: '账户', accD: '你的个人信息，以及你加入的工作空间。', name: '显示名称', email: '邮箱', role: '角色', roleV: '运营负责人 · 月织科技管理员', spaces: '工作空间', signOut: '退出登录', danger: '危险区域', delAcc: '删除账户', delAccD: '删除你的账户和个人数据。工作空间里的内容会保留给其他成员。', delConfirm: '确认删除账户？', delConfirmD: '这会立即退出登录，并在 7 天后永久删除你的个人数据。7 天内可以撤销。', cancel: '取消', del: '申请删除', delDone: '已申请删除，7 天内可撤销',
      lookT: '外观', lookD: '主题、密度和强调色会立刻应用到整个产品。', theme: '主题', tl: '浅色', td: '深色', ts: '跟随系统', density: '密度', dc: '紧凑', dd: '默认', dm: '舒适', lang: '语言', accent: '强调色', accentD: '每个 Space 还可以有自己的色相；这里是个人默认值。', hue: '色相 {h}°', reset: '恢复默认', preview: '预览', pv1: '主要按钮', pv2: '次要按钮', pv3: '已完成', pv4: '进行中', swatches: '预设色',
      modelT: '模型与预算', modelD: '为新建的智能体选择默认模型，并设置花费上限。', dm1: '默认模型', m1: '均衡 · 日常工作', m2: '深度 · 复杂推理', m3: '轻量 · 批量任务', effort: '推理强度', e1: '低', e2: '中', e3: '高', mBudget: '本月预算', mUsed: '已用 ¥{u} / ¥{b}', mOver: '超出预算时', o1: '暂停并通知我', o2: '先询问我', o3: '自动降级到轻量模型', perAgent: '单个智能体预算（每月）', pa1: '小析', pa2: '阿澜', pa3: '夜巡', alert80: '用到 80% 时提醒我',
      autoT: '自主程度默认值', autoD: '新智能体从这里继承。任何智能体都可以被单独调高或调低。', a1: '观察', a1d: '只读取与总结，不做任何改动', a2: '建议', a2d: '提出方案，由你执行', a3: '确认后执行', a3d: '改动前请求你的批准（推荐）', a4: '自主', a4d: '在预算与范围内直接执行', perAct: '按动作类型覆盖', ac1: '读取文件与网页', ac2: '写入草稿', ac3: '发送邮件或消息', ac4: '单次花费超过 ¥10', ac5: '删除或不可撤回的操作', pAuto: '自动', pAsk: '询问', pDeny: '禁止', note3: '不可撤回的操作始终需要审批，无法设为自动。',
      notifT: '通知', notifD: '选择每类事件通过哪些渠道提醒你。', ev1: '需要我审批', ev2: '被 @ 提及', ev3: '任务逾期', ev4: '智能体失败或被拦截', ev5: '每日摘要', ch1: '应用内', ch2: '邮件', ch3: '手机', quiet: '勿扰时段', quietD: '勿扰期间只推送需要审批的事项。', from: '从', to: '到', digest: '摘要时间', dg1: '每天 09:00', dg2: '每天 18:00', dg3: '每周一 09:00',
      keysT: '快捷键', keysD: '点击“录制”，再按下新的组合键。冲突时会提示。', searchKeys: '搜索快捷键', rec: '录制', recording: '请按下按键…', k1: '打开命令面板', k2: '新建任务', k3: '快速捕获', k4: '切换侧栏', k5: '搜索任务列表', k6: '跳转到收件箱', conflict: '“{k}” 已被“{x}”使用', keySet: '已设为 {k}', resetKeys: '恢复默认',
      privT: '隐私与记忆', privD: '控制智能体记住什么，以及数据如何被使用。', improve: '允许用我的使用数据改进产品', improveD: '不包含任务内容与文件。', retain: '会话保留时长', rt1: '30 天', rt2: '90 天', rt3: '永久', mem: '智能体记住的内容', memD: '这些记忆只在你有权限的范围内使用。', forgetAll: '全部忘记', forget: '忘记', forgot: '已忘记', mem1: '偏好简短的周报，附上数据来源', mem2: '客户称呼用“您”，邮件署名用“林知夏”', mem3: '每周五下午不安排会议', memEmpty: '没有记忆内容', exportD: '导出我的数据', exportT: '导出已申请，准备好后会发邮件给你',
      plugT: '插件', plugD: '插件可以增加工具与界面。每个插件只能使用你授予的权限。', pg1: '浏览器使用', pg1d: '读取与操作网页', pg2: '计算机使用', pg2d: '在隔离环境操作桌面应用', pg3: '日历同步', pg3d: '读取与写入日历', pg4: '代码审阅', pg4d: '读取仓库与 PR', perm: '权限：{p}', p_read: '只读', p_rw: '读写', p_sandbox: '沙箱', manage: '管理权限', enabledT: '已启用', disabledT: '已停用', plugToast: '插件状态已更新',
      undo: '撤销'
    },
    en: {
      title: 'Settings', saved: 'Saved automatically', saving: 'Saving…', s_account: 'Account', s_look: 'Appearance', s_model: 'Models & budgets', s_auto: 'Autonomy', s_notif: 'Notifications', s_keys: 'Shortcuts', s_priv: 'Privacy & memory', s_plug: 'Plugins',
      accT: 'Account', accD: 'Your personal details and the Spaces you belong to.', name: 'Display name', email: 'Email', role: 'Role', roleV: 'Head of Operations · Moonloom Labs admin', spaces: 'Spaces', signOut: 'Sign out', danger: 'Danger zone', delAcc: 'Delete account', delAccD: 'Deletes your account and personal data. Content in Spaces stays with other members.', delConfirm: 'Delete your account?', delConfirmD: 'You will be signed out now and your personal data is deleted permanently after 7 days. You can undo within 7 days.', cancel: 'Cancel', del: 'Request deletion', delDone: 'Deletion requested; you can undo within 7 days',
      lookT: 'Appearance', lookD: 'Theme, density and accent apply to the whole product immediately.', theme: 'Theme', tl: 'Light', td: 'Dark', ts: 'System', density: 'Density', dc: 'Compact', dd: 'Default', dm: 'Comfortable', lang: 'Language', accent: 'Accent colour', accentD: 'Each Space can also have its own hue; this is your personal default.', hue: 'Hue {h}°', reset: 'Reset', preview: 'Preview', pv1: 'Primary button', pv2: 'Secondary', pv3: 'Done', pv4: 'In progress', swatches: 'Presets',
      modelT: 'Models & budgets', modelD: 'Choose the default model for new agents and set spending limits.', dm1: 'Default model', m1: 'Balanced · everyday work', m2: 'Deep · complex reasoning', m3: 'Light · batch jobs', effort: 'Reasoning effort', e1: 'Low', e2: 'Medium', e3: 'High', mBudget: 'Monthly budget', mUsed: '¥{u} of ¥{b} used', mOver: 'When over budget', o1: 'Pause and notify me', o2: 'Ask me first', o3: 'Downgrade to the light model', perAgent: 'Per-agent budget (monthly)', pa1: 'Xiaoxi', pa2: 'Alan', pa3: 'Night Watch', alert80: 'Warn me at 80%',
      autoT: 'Autonomy defaults', autoD: 'New agents inherit these. Any agent can be raised or lowered individually.', a1: 'Observe', a1d: 'Read and summarise only; change nothing', a2: 'Suggest', a2d: 'Propose plans for you to carry out', a3: 'Act after approval', a3d: 'Ask before making changes (recommended)', a4: 'Autonomous', a4d: 'Act directly within budget and scope', perAct: 'Override by action type', ac1: 'Read files and web pages', ac2: 'Write drafts', ac3: 'Send email or messages', ac4: 'Single spend above ¥10', ac5: 'Delete or irreversible actions', pAuto: 'Auto', pAsk: 'Ask', pDeny: 'Deny', note3: 'Irreversible actions always need approval and cannot be set to automatic.',
      notifT: 'Notifications', notifD: 'Choose which channels alert you for each kind of event.', ev1: 'Needs my approval', ev2: 'I am mentioned', ev3: 'A task is overdue', ev4: 'An agent fails or is blocked', ev5: 'Daily digest', ch1: 'In app', ch2: 'Email', ch3: 'Mobile', quiet: 'Quiet hours', quietD: 'During quiet hours only approvals are pushed.', from: 'From', to: 'To', digest: 'Digest time', dg1: 'Daily 09:00', dg2: 'Daily 18:00', dg3: 'Mondays 09:00',
      keysT: 'Shortcuts', keysD: 'Press Record, then the new key combination. Conflicts are flagged.', searchKeys: 'Search shortcuts', rec: 'Record', recording: 'Press keys…', k1: 'Open command palette', k2: 'New task', k3: 'Quick capture', k4: 'Toggle sidebar', k5: 'Search task list', k6: 'Go to Inbox', conflict: '“{k}” is already used by “{x}”', keySet: 'Set to {k}', resetKeys: 'Reset to defaults',
      privT: 'Privacy & memory', privD: 'Control what agents remember and how data is used.', improve: 'Use my usage data to improve the product', improveD: 'Never includes task content or files.', retain: 'Session retention', rt1: '30 days', rt2: '90 days', rt3: 'Forever', mem: 'What agents remember', memD: 'Memories are only used within what you can access.', forgetAll: 'Forget all', forget: 'Forget', forgot: 'Forgotten', mem1: 'Prefers short weekly reports with data sources', mem2: 'Address customers formally; sign emails as “Lin Zhixia”', mem3: 'No meetings on Friday afternoons', memEmpty: 'Nothing remembered', exportD: 'Export my data', exportT: 'Export requested; we will email you when it is ready',
      plugT: 'Plugins', plugD: 'Plugins add tools and surfaces. Each plugin only gets the permissions you grant.', pg1: 'Browser use', pg1d: 'Read and operate web pages', pg2: 'Computer use', pg2d: 'Operate desktop apps in an isolated environment', pg3: 'Calendar sync', pg3d: 'Read and write calendars', pg4: 'Code review', pg4d: 'Read repositories and PRs', perm: 'Permission: {p}', p_read: 'Read-only', p_rw: 'Read and write', p_sandbox: 'Sandboxed', manage: 'Manage permissions', enabledT: 'Enabled', disabledT: 'Disabled', plugToast: 'Plugin updated',
      undo: 'Undo'
    }
  });

  var SECS = [['account', 'user'], ['look', 'sun'], ['model', 'wallet'], ['auto', 'shield-check'], ['notif', 'bell'], ['keys', 'keyboard'], ['priv', 'lock'], ['plug', 'zap']];
  var KEYS0 = [['k1', '⌘ K'], ['k2', 'N'], ['k3', '⌘ J'], ['k4', '⌘ \\'], ['k5', '/'], ['k6', 'G I']];
  var ACC = ['violet', 'indigo', 'teal', 'green', 'amber', 'rose'];
  SC.css('settings', [
    '.stg{display:grid;grid-template-columns:216px minmax(0,1fr);gap:40px;padding:24px 32px 64px;max-width:1080px;margin:0 auto;align-items:start}',
    '.stg-rail{position:sticky;top:12px;display:flex;flex-direction:column;gap:2px}.stg-rail h1{margin:2px 8px 12px;font-size:20px;line-height:28px;font-weight:600}.stg-rail .nav__item[aria-selected="true"]{background:var(--dsw-specific-sidebar-nav-item-active);color:var(--dsw-alias-label-primary);font-weight:500}.stg-rail .nav__item[aria-selected="true"] .ic{color:var(--dsw-alias-label-primary)}.stg-rail .nav__item:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:1px}',
    '.stg-main{display:flex;flex-direction:column;gap:28px;min-width:0}.stg-h{display:flex;align-items:flex-start;gap:12px}.stg-h>div:first-child{flex:1;min-width:0}.stg-h h2{font-size:20px;line-height:28px;font-weight:600}.stg-h p{font-size:13px;color:var(--dsw-alias-label-tertiary);margin-top:2px}.stg-saved{display:inline-flex;gap:6px;align-items:center;font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;padding-top:4px}.stg-saved .ok{color:var(--dsw-alias-state-success-primary);display:inline-flex}',
    '.stg-g>.sec-head{padding-bottom:8px}.stg-g .well{padding-block:4px}.stg-g .well .row{min-height:calc(var(--dsx-row-h) + 12px)}.stg-g .well .row:last-child{border-bottom:0}.stg-g .well .seg{background:var(--dsw-alias-bg-base)}.stg-g .row__title{white-space:normal}.stg-g .row__sub{white-space:normal}.stg-c{display:flex;gap:8px;align-items:center;flex:none;flex-wrap:wrap;justify-content:flex-end}.stg-g .select,.stg-g .input{width:auto}',
    '.stg-sw{display:flex;gap:10px;align-items:center}.stg-sw button{all:unset;box-sizing:border-box;width:24px;height:24px;border-radius:50%;cursor:pointer;display:grid;place-items:center;color:#fff;position:relative}.stg-sw button:focus-visible{outline:2px solid var(--dsw-alias-label-secondary);outline-offset:2px}.stg-sw button[aria-pressed="true"]{box-shadow:0 0 0 2px var(--dsw-alias-bg-base),0 0 0 3.5px var(--dsw-alias-label-secondary)}.stg-sw .ic{color:#fff;width:14px;height:14px;stroke-width:2}.stg-sw button:not([aria-pressed="true"]) .ic{display:none}',
    '.stg-pv{display:grid;gap:16px}.stg-pv__r{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.stg-pv a{color:var(--dsw-alias-link);text-decoration:none}.stg-pv a:hover{text-decoration:underline}.stg-pv .row[data-on="1"] .row__title{color:var(--dsw-alias-brand-accent)}',
    '.stg-rc{cursor:pointer;align-items:flex-start}.stg-rc input{position:absolute;opacity:0;pointer-events:none}.stg-rc .radio{width:16px;height:16px;border-radius:50%;corner-shape:round;box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l4);flex:none;margin-top:3px}.stg-rc input:checked~.radio{box-shadow:inset 0 0 0 5px var(--dsw-alias-brand-accent)}.stg-rc input:focus-visible~.radio{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}',
    '.stg-bud{display:grid;grid-template-columns:minmax(80px,120px) minmax(0,1fr) 56px;gap:12px;align-items:center;font-size:13px;width:100%}.stg-bud input[type=range],.stg-rng{accent-color:var(--dsw-alias-brand-accent);width:100%;min-width:0}.stg-bud output{text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}.stg-bud .nm{display:flex;gap:8px;align-items:center;min-width:0}',
    '.stg-mx{display:grid;grid-template-columns:minmax(0,1fr) repeat(3,64px);gap:0 8px;align-items:center}.stg-mx--h{font-size:12px;color:var(--dsw-alias-label-tertiary);padding:8px 0;text-align:center}.stg-mx--h span:first-child{text-align:left}.stg-mx .switch{justify-self:center}.stg-mx.row{padding-block:6px}',
    '.stg-key.is-rec .row__title{color:var(--dsw-alias-brand-accent)}.stg-find{position:relative;max-width:320px;flex:1}.stg-find .ic{position:absolute;left:12px;top:10px}.stg-find .input{padding-left:34px;width:100%}.stg-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
    '.stg-pg .ic{color:var(--dsw-alias-label-tertiary)}.stg-pg.is-off .row__title{color:var(--dsw-alias-label-tertiary)}.stg-dng .row__title{color:var(--dsw-alias-state-error-primary)}',
    '@container app (max-width:900px){.stg{grid-template-columns:minmax(0,1fr);gap:16px;padding:16px}.stg-rail{position:static;flex-direction:row;overflow-x:auto;gap:4px;scrollbar-width:none;margin:0 -4px;padding:0 4px}.stg-rail h1{display:none}.stg-rail .nav__item{width:auto;flex:none;height:36px}}',
    '@container app (max-width:560px){.stg{padding:12px 16px 40px}.stg-g .well .row{flex-wrap:wrap;min-height:44px;padding-block:10px}.stg-c{justify-content:flex-start;width:100%}.stg-g .select,.stg-g .input{width:100%}.stg-bud{grid-template-columns:76px minmax(0,1fr) 48px}.stg-mx{grid-template-columns:minmax(0,1fr) repeat(3,48px)}.stg-find{max-width:none}}'
  ].join(''));

  SC.register({
    id: 'settings', group: 'system', icon: 'settings', title: { zh: '设置', en: 'Settings' },
    desc: { zh: '账户、外观（主题/密度/强调色相）、模型与预算、自主程度、通知、快捷键、隐私与记忆、插件', en: 'Account, appearance (theme, density, accent hue), models and budgets, autonomy, notifications, shortcuts, privacy and memory, plugins' }, keywords: 'settings preferences theme density accent models budget autonomy notifications shortcuts privacy memory plugins 设置',
    render: function (el) {
      var sec = 'account', content, savedT = null, st = { name: SC.L('林知夏', 'Lin Zhixia'), model: 'm1', effort: 'e2', over: 'o2', budget: 2000, used: 1240, agentBud: { pa1: 600, pa2: 500, pa3: 200 }, alert: true, level: 'a3', perAct: { ac1: 'pAuto', ac2: 'pAuto', ac3: 'pAsk', ac4: 'pAsk', ac5: 'pAsk' }, notif: { ev1: [1, 1, 1], ev2: [1, 0, 1], ev3: [1, 1, 0], ev4: [1, 1, 1], ev5: [0, 1, 0] }, quiet: true, qf: '22:00', qt: '08:00', digest: 'dg1', improve: false, retain: 'rt2', mem: ['mem1', 'mem2', 'mem3'], plug: { pg1: 1, pg2: 0, pg3: 1, pg4: 1 }, keys: KEYS0.map(function (k) { return k.slice(); }), keyQ: '', rec: null };
      function tag(text, tone, dot) { return '<span class="tag' + (tone ? ' tag--' + tone : '') + '">' + (dot ? '<i class="dot dot--' + dot + '"></i>' : '') + esc(text) + '</span>'; }
      function saved() { clearTimeout(savedT); var n = $('.stg-saved', content); if (n) { n.innerHTML = '<span class="ofb-spin" style="width:12px;height:12px;border-radius:50%;border:1.5px solid var(--dsw-alias-bg-multi-select);border-top-color:var(--dsw-alias-brand-accent);display:inline-block;animation:ofbspin .8s linear infinite"></span>' + esc(S('saving')); savedT = setTimeout(function () { var m = $('.stg-saved', content); if (m) m.innerHTML = '<span class="ok">' + I('check', 14) + '</span>' + esc(S('saved')); }, 500); } }
      function row(t, d, c, cls) { return '<div class="row' + (cls ? ' ' + cls : '') + '"><div class="row__main"><div class="row__title">' + esc(t) + '</div>' + (d ? '<div class="row__sub">' + esc(d) + '</div>' : '') + '</div><div class="stg-c">' + c + '</div></div>'; }
      function group(title, body, cls) { return '<section class="stg-g' + (cls ? ' ' + cls : '') + '">' + (title ? '<div class="sec-head"><h3 class="t-title">' + esc(title) + '</h3></div>' : '') + '<div class="well">' + body + '</div></section>'; }
      function seg(id, opts, cur, lbl) { return '<div class="seg" role="group" aria-label="' + esc(lbl || '') + '">' + opts.map(function (o) { return '<button type="button" data-seg="' + id + '" data-v="' + o[0] + '" aria-pressed="' + (cur === o[0]) + '">' + esc(o[1]) + '</button>'; }).join('') + '</div>'; }
      function sw(id, on, lbl) { return '<button class="switch" type="button" role="switch" data-sw="' + id + '" aria-checked="' + !!on + '" aria-label="' + esc(lbl) + '"></button>'; }
      function sel(id, opts, cur, lbl) { return '<select class="select" data-sel="' + id + '" aria-label="' + esc(lbl) + '">' + opts.map(function (m) { return '<option value="' + m + '"' + (cur === m ? ' selected' : '') + '>' + esc(S(m)) + '</option>'; }).join('') + '</select>'; }
      function head(k) { return '<div class="stg-h"><div><h2>' + esc(S(k + 'T')) + '</h2><p>' + esc(S(k + 'D')) + '</p></div><span class="stg-saved" aria-live="polite"><span class="ok">' + I('check', 14) + '</span>' + esc(S('saved')) + '</span></div>'; }
      function accName(v) { return SC.t('chrome.accent.' + v); }
      function secHTML() {
        var th = SC.state.theme, dn = SC.state.density, lg = SC.state.lang, h = '';
        if (sec === 'account') {
          h = head('acc') + group('', row(S('name'), '', SC.avatar(st.name, { size: 'lg' }) + '<input class="input" id="stg-name" style="width:200px" value="' + esc(st.name) + '" aria-label="' + esc(S('name')) + '">') + row(S('email'), '', '<input class="input" style="width:240px" value="zhixia@moonloom.example" readonly aria-label="' + esc(S('email')) + '">') + row(S('role'), '', '<span class="c-2" style="font-size:13px">' + esc(S('roleV')) + '</span>') + row(S('spaces'), '', tag(SC.L('月织科技', 'Moonloom Labs'), 'info') + tag(SC.L('个人空间', 'Personal')) + tag(SC.L('开源社区', 'Open Source Guild'))) + row(S('signOut'), '', '<button class="btn btn--sm btn--outline" type="button" data-signout>' + I('log-out', 14) + esc(S('signOut')) + '</button>')) +
            group(S('danger'), '<div class="row stg-dng"><div class="row__main"><div class="row__title">' + esc(S('delAcc')) + '</div><div class="row__sub">' + esc(S('delAccD')) + '</div></div><div class="stg-c"><button class="btn btn--sm btn--danger" type="button" data-delacc>' + esc(S('delAcc')) + '</button></div></div>');
        } else if (sec === 'look') {
          var cur = SC.state.accent || 'violet';
          h = head('look') + group('', row(S('theme'), '', seg('theme', [['light', S('tl')], ['dark', S('td')], ['system', S('ts')]], th, S('theme'))) + row(S('density'), '', seg('density', [['compact', S('dc')], ['default', S('dd')], ['comfortable', S('dm')]], dn, S('density'))) + row(S('lang'), '', seg('lang', [['zh', '中文'], ['en', 'English']], lg, S('lang'))) +
            row(S('accent'), S('accentD'), '<div class="stg-sw" role="group" aria-label="' + esc(S('swatches')) + '">' + ACC.map(function (v) { return '<button type="button" data-acc="' + v + '" aria-pressed="' + (cur === v) + '" aria-label="' + esc(accName(v)) + '" title="' + esc(accName(v)) + '">' + I('check', 14) + '</button>'; }).join('') + '</div><button class="btn btn--sm btn--ghost" type="button" data-hreset' + (cur === 'violet' ? ' disabled' : '') + '>' + esc(S('reset')) + '</button>')) +
            '<section class="stg-g stg-pv" aria-label="' + esc(S('preview')) + '"><div class="sec-head"><h3 class="t-title">' + esc(S('preview')) + '</h3><span class="t-meta">' + esc(accName(cur)) + '</span></div>' +
            '<div class="stg-pv__r"><button class="btn btn--primary" type="button">' + esc(S('pv1')) + '</button><button class="btn btn--accent" type="button">' + esc(S('pv4')) + '</button><button class="btn btn--outline" type="button">' + esc(S('pv2')) + '</button>' + tag(S('pv3'), 'ok', 'ok') + tag(S('pv4'), 'info', 'info') + '<a href="javascript:void(0)">' + esc(S('manage')) + '</a></div>' +
            '<div class="bar" role="progressbar" aria-valuenow="64" aria-valuemin="0" aria-valuemax="100" style="max-width:420px"><i style="width:64%"></i></div>' +
            '<div class="rows" style="max-width:520px"><div class="row" data-on="1"><div class="row__main"><div class="row__title">' + esc(S('pg1')) + '</div><div class="row__sub">' + esc(S('pg1d')) + '</div></div><button class="switch" type="button" role="switch" aria-checked="true" aria-label="' + esc(S('pg1')) + '" data-pvsw></button></div><div class="row"><div class="row__main"><div class="row__title">' + esc(S('pg2')) + '</div><div class="row__sub">' + esc(S('pg2d')) + '</div></div><button class="switch" type="button" role="switch" aria-checked="false" aria-label="' + esc(S('pg2')) + '" data-pvsw></button></div></div></section>';
        } else if (sec === 'model') {
          var pct = Math.round(st.used / st.budget * 100);
          h = head('model') + group('', row(S('dm1'), '', sel('model', ['m1', 'm2', 'm3'], st.model, S('dm1'))) + row(S('effort'), '', seg('effort', [['e1', S('e1')], ['e2', S('e2')], ['e3', S('e3')]], st.effort, S('effort'))) +
            '<div class="row" style="flex-wrap:wrap"><div class="row__main"><div class="row__title">' + esc(S('mBudget')) + '</div><div class="row__sub" id="stg-bud-t">' + esc(S('mUsed', { u: st.used.toLocaleString(), b: st.budget.toLocaleString() })) + '</div></div><div class="stg-c"><span style="position:relative;display:inline-block;width:150px"><span class="c-3" style="position:absolute;left:12px;top:6px">¥</span><input class="input num" id="stg-bud" type="number" min="100" step="100" value="' + st.budget + '" style="padding-left:26px;width:100%" aria-label="' + esc(S('mBudget')) + '"></span></div><div class="bar bar--' + (pct >= 80 ? 'warn' : 'acc') + '" id="stg-bud-p" role="progressbar" aria-valuenow="' + Math.min(100, pct) + '" aria-valuemin="0" aria-valuemax="100" style="flex-basis:100%;margin-top:4px"><i style="width:' + Math.min(100, pct) + '%"></i></div></div>' +
            row(S('alert80'), '', sw('alert', st.alert, S('alert80'))) + row(S('mOver'), '', sel('over', ['o1', 'o2', 'o3'], st.over, S('mOver')))) +
            group(S('perAgent'), ['pa1', 'pa2', 'pa3'].map(function (k) { return '<div class="row"><div class="stg-bud"><span class="nm">' + SC.avatar(S(k), { size: 'xs', agent: true }) + '<span style="overflow:hidden;text-overflow:ellipsis">' + esc(S(k)) + '</span></span><input type="range" min="0" max="1000" step="50" value="' + st.agentBud[k] + '" data-ab="' + k + '" aria-label="' + esc(S(k)) + '"><output>¥' + st.agentBud[k] + '</output></div></div>'; }).join(''));
        } else if (sec === 'auto') {
          h = head('auto') + group(S('autoT'), '<div role="radiogroup" aria-label="' + esc(S('autoT')) + '">' + ['a1', 'a2', 'a3', 'a4'].map(function (k) { return '<label class="row stg-rc row--link"><input type="radio" name="stg-lv" value="' + k + '"' + (st.level === k ? ' checked' : '') + '><span class="radio" aria-hidden="true"></span><span class="row__main"><span class="row__title">' + esc(S(k)) + '</span><span class="row__sub">' + esc(S(k + 'd')) + '</span></span></label>'; }).join('') + '</div>') +
            group(S('perAct'), ['ac1', 'ac2', 'ac3', 'ac4', 'ac5'].map(function (k) { var irr = k === 'ac5'; return row(S(k), irr ? S('note3') : '', seg('act:' + k, [['pAuto', S('pAuto')], ['pAsk', S('pAsk')], ['pDeny', S('pDeny')]].filter(function (o) { return !(irr && o[0] === 'pAuto'); }), st.perAct[k], S(k))); }).join(''));
        } else if (sec === 'notif') {
          h = head('notif') + group('', '<div class="stg-mx stg-mx--h" aria-hidden="true"><span></span>' + ['ch1', 'ch2', 'ch3'].map(function (c) { return '<span>' + esc(S(c)) + '</span>'; }).join('') + '</div>' + ['ev1', 'ev2', 'ev3', 'ev4', 'ev5'].map(function (e) { return '<div class="row stg-mx"><div class="row__main"><div class="row__title" style="font-weight:400">' + esc(S(e)) + '</div></div>' + [0, 1, 2].map(function (c) { return sw('n:' + e + ':' + c, st.notif[e][c], S(e) + ' · ' + S('ch' + (c + 1))); }).join('') + '</div>'; }).join('')) +
            group('', row(S('quiet'), S('quietD'), sw('quiet', st.quiet, S('quiet')) + '<span class="t-meta">' + esc(S('from')) + '</span><input class="input" type="time" data-t="qf" value="' + st.qf + '" style="width:104px" ' + (st.quiet ? '' : 'disabled') + ' aria-label="' + esc(S('from')) + '"><span class="t-meta">' + esc(S('to')) + '</span><input class="input" type="time" data-t="qt" value="' + st.qt + '" style="width:104px" ' + (st.quiet ? '' : 'disabled') + ' aria-label="' + esc(S('to')) + '">') + row(S('digest'), '', sel('digest', ['dg1', 'dg2', 'dg3'], st.digest, S('digest'))));
        } else if (sec === 'keys') {
          var qk = st.keyQ.toLowerCase();
          h = head('keys') + '<div class="stg-tools"><div class="stg-find">' + I('search', 16) + '<input class="input" id="stg-kq" type="search" placeholder="' + esc(S('searchKeys')) + '" value="' + esc(st.keyQ) + '" aria-label="' + esc(S('searchKeys')) + '"></div><button class="btn btn--sm btn--ghost" type="button" data-kreset>' + I('undo', 14) + esc(S('resetKeys')) + '</button></div>' + group('', st.keys.filter(function (k) { return !qk || S(k[0]).toLowerCase().indexOf(qk) >= 0 || k[1].toLowerCase().indexOf(qk) >= 0; }).map(function (k) { var rec = st.rec === k[0]; return row(S(k[0]), '', (rec ? '<span class="kbd">' + esc(S('recording')) + '</span>' : SC.kbd(k[1])) + '<button class="btn btn--sm btn--outline" type="button" data-rec="' + k[0] + '" aria-pressed="' + rec + '">' + esc(S('rec')) + '</button>', 'stg-key' + (rec ? ' is-rec' : '')); }).join(''));
        } else if (sec === 'priv') {
          h = head('priv') + group('', row(S('improve'), S('improveD'), sw('improve', st.improve, S('improve'))) + row(S('retain'), '', seg('retain', [['rt1', S('rt1')], ['rt2', S('rt2')], ['rt3', S('rt3')]], st.retain, S('retain'))) + row(S('exportD'), '', '<button class="btn btn--sm btn--outline" type="button" data-export>' + I('download', 14) + esc(S('exportT')) + '</button>')) +
            group(S('mem'), '<div class="row"><div class="row__main"><div class="row__sub" style="font-size:13px">' + esc(S('memD')) + '</div></div><div class="stg-c"><button class="btn btn--sm btn--danger" type="button" data-forgetall' + (st.mem.length ? '' : ' disabled') + '>' + esc(S('forgetAll')) + '</button></div></div>' + (st.mem.length ? st.mem.map(function (m) { return '<div class="row">' + I('sparkles', 16) + '<div class="row__main"><div class="row__title" style="font-weight:400;white-space:normal">' + esc(S(m)) + '</div></div><button class="btn btn--sm btn--ghost" type="button" data-forget="' + m + '">' + esc(S('forget')) + '</button></div>'; }).join('') : '<div class="empty"><div class="t-meta">' + esc(S('memEmpty')) + '</div></div>'));
        } else {
          h = head('plug') + group('', [['pg1', 'globe', 'p_rw'], ['pg2', 'monitor', 'p_sandbox'], ['pg3', 'calendar-clock', 'p_rw'], ['pg4', 'git-branch', 'p_read']].map(function (p) { var on = st.plug[p[0]]; return '<div class="row stg-pg' + (on ? '' : ' is-off') + '">' + I(p[1], 16) + '<div class="row__main"><div class="row__title">' + esc(S(p[0])) + ' ' + tag(S(on ? 'enabledT' : 'disabledT'), on ? 'ok' : '') + '</div><div class="row__sub">' + esc(S(p[0] + 'd')) + ' · ' + esc(S('perm', { p: S(p[2]) })) + '</div></div><div class="stg-c"><button class="btn btn--sm btn--ghost" type="button" data-manage="' + p[0] + '">' + esc(S('manage')) + '</button>' + sw('plug:' + p[0], on, S(p[0])) + '</div></div>'; }).join(''));
        }
        return h;
      }
      function paintAcc() {
        $$('[data-acc]', content).forEach(function (b) {
          try { var p = SC.color.probe(b.dataset.acc, SC.state.dark); b.style.background = SC.color.rgbStr(p['brand-accent']); } catch (err) { /* probe unavailable: swatch keeps the accent token */ b.style.background = 'var(--dsw-alias-brand-accent)'; }
        });
      }
      function view(focus) {
        var top = $('.app__scroll', el), sc = top ? top.scrollTop : 0;
        content.innerHTML = '<div class="stg"><nav class="stg-rail" role="tablist" aria-orientation="vertical" aria-label="' + esc(S('title')) + '"><h1>' + esc(S('title')) + '</h1>' + SECS.map(function (s) { return '<button class="nav__item" type="button" role="tab" data-sec="' + s[0] + '" aria-selected="' + (sec === s[0]) + '" tabindex="' + (sec === s[0] ? 0 : -1) + '">' + I(s[1], 16) + esc(S('s_' + s[0])) + '</button>'; }).join('') + '</nav><main class="stg-main" role="tabpanel">' + secHTML() + '</main></div>';
        paintAcc();
        if (top) top.scrollTop = sc; if (focus) { var n = $(focus, content); if (n) n.focus(); }
      }
      content = SC.mountShell(el, { active: 'settings', title: S('title'), actions: '' });
      view();
      var offAcc = SC.on('accent', function () { if (sec === 'look') view(); });
      var offTheme = SC.on('theme', function () { if (sec === 'look') paintAcc(); });

      el.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b || !content.contains(b)) return; var d = b.dataset;
        if (d.sec) { sec = d.sec; view('[data-sec="' + sec + '"]'); return; }
        if (d.seg) {
          var k = d.seg, v = d.v;
          if (k === 'theme') { SC.setTheme(v); } else if (k === 'density') { SC.setDensity(v); } else if (k === 'lang') { SC.setLang(v); return; }
          else if (k === 'effort' || k === 'retain') st[k] = v; else if (k.indexOf('act:') === 0) st.perAct[k.slice(4)] = v;
          view('[data-seg="' + k + '"][data-v="' + v + '"]'); saved(); return;
        }
        if (d.acc) { SC.setAccent(d.acc); view('[data-acc="' + d.acc + '"]'); saved(); return; }
        if (b.hasAttribute('data-hreset')) { SC.setAccent('violet'); view('[data-acc="violet"]'); saved(); return; }
        if (b.hasAttribute('data-pvsw')) { b.setAttribute('aria-checked', b.getAttribute('aria-checked') !== 'true'); return; }
        if (d.sw) {
          var kk = d.sw, on = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', on);
          if (kk.indexOf('n:') === 0) { var p = kk.split(':'); st.notif[p[1]][+p[2]] = on ? 1 : 0; } else if (kk.indexOf('plug:') === 0) { st.plug[kk.slice(5)] = on ? 1 : 0; view('[data-sw="' + kk + '"]'); SC.toast({ title: S('plugToast'), desc: S(kk.slice(5)) + ' · ' + S(on ? 'enabledT' : 'disabledT'), tone: 'info' }); } else { st[kk] = on; if (kk === 'quiet') view('[data-sw="quiet"]'); }
          saved(); return;
        }
        if (d.rec) { st.rec = st.rec === d.rec ? null : d.rec; view('[data-rec="' + d.rec + '"]'); return; }
        if (b.hasAttribute('data-kreset')) { st.keys = KEYS0.map(function (k) { return k.slice(); }); st.rec = null; view(); saved(); return; }
        if (d.forget) { var m = d.forget; st.mem = st.mem.filter(function (x) { return x !== m; }); view(); saved(); SC.toast({ title: S('forgot'), desc: S(m), tone: 'info', action: { label: S('undo'), onClick: function () { st.mem.push(m); view(); } } }); return; }
        if (b.hasAttribute('data-forgetall')) { var all = st.mem; st.mem = []; view(); saved(); SC.toast({ title: S('forgot'), tone: 'info', action: { label: S('undo'), onClick: function () { st.mem = all; view(); } } }); return; }
        if (b.hasAttribute('data-export')) { SC.toast({ title: S('exportT'), tone: 'success' }); return; }
        if (d.manage) { SC.toast({ title: S('manage') + ' · ' + S(d.manage), tone: 'info' }); return; }
        if (b.hasAttribute('data-signout')) { SC.toast({ title: S('signOut') + SC.L('（演示）', ' (demo)'), tone: 'info' }); return; }
        if (b.hasAttribute('data-delacc')) { SC.dialog({ title: S('delConfirm'), desc: S('delConfirmD'), alert: true, actions: [{ label: S('cancel'), value: false }, { label: S('del'), value: 'y', tone: 'danger' }] }).then(function (v) { if (v === 'y') SC.toast({ title: S('delDone'), tone: 'warning', action: { label: S('undo') } }); }); }
      });
      el.addEventListener('change', function (e) {
        var t = e.target;
        if (t.dataset.sel) { st[t.dataset.sel] = t.value; saved(); return; }
        if (t.dataset.t) { st[t.dataset.t] = t.value; saved(); return; }
        if (t.name === 'stg-lv') { st.level = t.value; saved(); }
      });
      el.addEventListener('input', function (e) {
        var t = e.target;
        if (t.id === 'stg-bud') { st.budget = Math.max(100, +t.value || 100); var pct = Math.round(st.used / st.budget * 100); $('#stg-bud-t', content).textContent = S('mUsed', { u: st.used.toLocaleString(), b: st.budget.toLocaleString() }); var bp = $('#stg-bud-p', content); bp.className = 'bar bar--' + (pct >= 80 ? 'warn' : 'acc'); bp.setAttribute('aria-valuenow', Math.min(100, pct)); bp.firstChild.style.width = Math.min(100, pct) + '%'; saved(); }
        else if (t.dataset.ab) { st.agentBud[t.dataset.ab] = +t.value; t.nextElementSibling.textContent = '¥' + t.value; saved(); }
        else if (t.id === 'stg-name') { st.name = t.value; saved(); }
        else if (t.id === 'stg-kq') { st.keyQ = t.value; var pos = t.selectionStart; view('#stg-kq'); var n = $('#stg-kq', content); n.setSelectionRange(pos, pos); }
      });
      function key(e) {
        if (st.rec && !/^(Shift|Control|Alt|Meta)$/.test(e.key)) {
          e.preventDefault(); e.stopPropagation();
          if (e.key === 'Escape') { st.rec = null; view(); return; }
          var combo = (e.metaKey ? '⌘ ' : '') + (e.ctrlKey ? '⌃ ' : '') + (e.altKey ? '⌥ ' : '') + (e.shiftKey ? '⇧ ' : '') + (e.key.length === 1 ? e.key.toUpperCase() : e.key), conf = st.keys.filter(function (k) { return k[1] === combo && k[0] !== st.rec; })[0], me = st.rec;
          if (conf) { SC.toast({ title: S('conflict', { k: combo, x: S(conf[0]) }), tone: 'warning' }); return; }
          st.keys.forEach(function (k) { if (k[0] === me) k[1] = combo; }); st.rec = null; view('[data-rec="' + me + '"]'); saved(); SC.toast({ title: S('keySet', { k: combo }), tone: 'success' });
        }
      }
      window.addEventListener('keydown', key, true);
      el.addEventListener('keydown', function (e) {
        var t = e.target;
        if (t.getAttribute && t.getAttribute('role') === 'tab' && t.dataset.sec && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); var tabs = $$('[data-sec]', content), i = tabs.indexOf(t); var n = tabs[(i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]; sec = n.dataset.sec; view('[data-sec="' + sec + '"]'); }
      });
      return function () { window.removeEventListener('keydown', key, true); };
    }
  });
})();
