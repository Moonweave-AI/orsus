/* Workforce offboarding: stepper wizard preview (reason, hand-offs, access and budget, knowledge export, confirm), live execution with a failed step and retry,
   and the receipt with archive and rehire. Keyboard: Enter advances inside fields, completed steps are buttons, the confirm field gates the destructive action. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('ofb', {
    zh: {
      title: '人力', crumb: '离职流程', demo: '演示状态', sWiz: '向导', sRetry: '执行失败', sDone: '已完成', sLoad: '加载中', sNone: '无待交接', sErr: '加载失败',
      name: '夜巡', role: '代码审阅 · 工程圈', preview: '预览：以下步骤不会真正执行，直到最后一步确认。', stepOf: '步骤 {a} / {b}', back: '上一步', next: '下一步', cancel: '取消', cancelDone: '已取消，没有任何改动', save: '保存',
      s1: '原因', s2: '交接', s3: '访问与预算', s4: '知识导出', s5: '确认', s6: '执行',
      r1: '试用期未通过', r1d: '评分或隐藏测试未达到要求', r2: '角色调整', r2d: '职责被合并或不再需要', r3: '成本原因', r3d: '预算收紧，暂停这个角色', r4: '其他', r4d: '在说明里写明原因', reasonT: '为什么要让 {n} 离职', note: '说明', notePh: '写给审计账本和后续评审人看的说明', noteReq: '请选择原因；选择“其他”时需要写说明。', when: '生效方式', wNow: '立即停止', wNowD: '正在执行的任务会被中断，并标记为未完成', wDrain: '完成当前任务后停止', wDrainD: '不再接新任务，最长等待 30 分钟',
      hT: '交接未完成的工作', hD: '每一项都要有去向，否则离职后会成为无人负责的事项。', open: '未完成事项', dest: '去向', pick: '选择去向', bulk: '全部交给 顾川', toGu: '交给 顾川', toChen: '交给 陈野', toAl: '交给 阿澜（智能体）', toArc: '归档，不再执行', toCancel: '取消', hErr: '还有 {n} 项没有选择去向', hOk: '所有事项都有去向', ty_task: '任务', ty_sched: '定时', ty_thread: '订阅',
      o1: '审阅 PR #482（等待合并）', o2: '审阅 PR #487', o3: '每日 PR 巡检', o4: '订阅 #值班 告警线程', hEmptyT: '没有需要交接的事项', hEmptyD: '夜巡 当前没有任务、定时或订阅，可以直接进入下一步。',
      aT: '访问与预算', aD: '这些权限会在执行时撤销。撤销不可恢复，重新雇用需要重新授权。', willStop: '执行后将停止', must: '必须', a1: '撤销 GitHub 读写令牌（atlas-core）', a2: '撤销 CI 只读凭据', a3: '从 3 个频道移除', a4: '停止心跳与全部定时任务', a5: '释放今日预算 ¥44.0，回到工程圈', keep: '保留只读账号 7 天，便于追溯', keepD: '只读，不能执行任何动作，7 天后自动撤销',
      kT: '导出知识', kD: '导出的内容可在离职后仍被组织使用。私有记忆在归档期满后会被删除。', k1: '章程与版本历史（v1–v2）', k2: '记忆事实 17 条（含来源）', k3: '职责账本 42 条', k4: '评分卡与隐藏测试结果（仅评审人可见）', fmt: '格式', fmtJ: 'JSON', fmtM: 'Markdown', to: '保存到', toSp: '工程圈共享空间', toDl: '仅下载到本机', toOrg: '去除个人标识后并入组织记忆', toOrgD: '之后其他智能体可以参考这些经验',
      cT: '确认离职', cD: '请核对下面的变更。归档后 30 天内可以重新雇用。', rev: '可恢复', irrev: '不可恢复', rv1: '档案与章程归档保留 30 天，可一键重新雇用', rv2: '导出的知识文件保留在共享空间', iv1: '所有凭据与令牌立即撤销', iv2: '今日预算释放，无法回收', iv3: '30 天后私有记忆与职责账本永久删除', typeT: '输入 {n} 以确认', typePh: '{n}', typeErr: '名称不匹配', run: '确认并执行离职', sum: '摘要', sumR: '原因', sumH: '交接', sumA: '撤销访问', sumK: '导出', sumOn: '{n} 项', sumNone: '无',
      xT: '正在执行离职', xD: '请保持此页面打开。每一步都会记录到审计账本。', xS1: '交接 {n} 项未完成事项', xS2: '撤销访问与凭据', xS3: '导出知识到工程圈共享空间', xS4: '释放预算并停止心跳', xS5: '归档档案', st_wait: '等待', st_run: '进行中', st_ok: '完成', st_fail: '失败', failT: '“撤销访问与凭据”失败', failD: 'CI 凭据服务超时，GitHub 令牌已撤销，CI 凭据仍然有效。其余步骤已暂停，没有跳过。', retry: '重试这一步', retried: '已重试，凭据已撤销', skipT: '后面的步骤会在这一步成功后继续', pauseNote: '已暂停',
      dT: '{n} 已离职', dD: '所有步骤已完成，回执已写入审计账本。', rc: '回执', rcId: '回执编号', rcAt: '完成时间', rcBy: '操作人', rcBy2: '林知夏', rcAt2: '11 月 16 日 13:42', arch: '归档到 12 月 16 日', archD: '30 天内可重新雇用；之后私有记忆与职责账本将被永久删除。', rehire: '重新雇用', rehired: '已创建重新雇用需求，沿用原章程', dl: '下载回执', dled: '回执已生成（演示）', toList: '返回招聘需求', undoNote: '撤销窗口',
      errT: '无法加载离职流程', errD: '连接被中断，没有执行任何改动。', retryL: '重试', reloaded: '已重新加载'
    },
    en: {
      title: 'Workforce', crumb: 'Offboarding', demo: 'Demo state', sWiz: 'Wizard', sRetry: 'Execution failed', sDone: 'Completed', sLoad: 'Loading', sNone: 'Nothing to hand off', sErr: 'Load failed',
      name: 'Night Watch', role: 'Code review · Engineering circle', preview: 'Preview: nothing below runs until you confirm on the last step.', stepOf: 'Step {a} of {b}', back: 'Back', next: 'Next', cancel: 'Cancel', cancelDone: 'Cancelled, nothing changed', save: 'Save',
      s1: 'Reason', s2: 'Hand-off', s3: 'Access and budget', s4: 'Knowledge export', s5: 'Confirm', s6: 'Execute',
      r1: 'Probation not passed', r1d: 'Scores or hidden tests fell short', r2: 'Role change', r2d: 'Duties merged or no longer needed', r3: 'Cost', r3d: 'Budget tightened; pause this role', r4: 'Other', r4d: 'Explain in the note', reasonT: 'Why is {n} leaving', note: 'Note', notePh: 'A note for the audit ledger and future reviewers', noteReq: 'Choose a reason; “Other” needs a note.', when: 'How it takes effect', wNow: 'Stop immediately', wNowD: 'Running tasks are interrupted and marked unfinished', wDrain: 'Stop after current tasks', wDrainD: 'No new tasks; waits up to 30 minutes',
      hT: 'Hand off unfinished work', hD: 'Every item needs a destination, otherwise it becomes ownerless after offboarding.', open: 'Open items', dest: 'Destination', pick: 'Choose a destination', bulk: 'Give all to Gu Chuan', toGu: 'Hand to Gu Chuan', toChen: 'Hand to Chen Ye', toAl: 'Hand to Alan (agent)', toArc: 'Archive, stop running', toCancel: 'Cancel it', hErr: '{n} items still have no destination', hOk: 'Every item has a destination', ty_task: 'Task', ty_sched: 'Schedule', ty_thread: 'Subscription',
      o1: 'Review PR #482 (waiting to merge)', o2: 'Review PR #487', o3: 'Daily PR scan', o4: 'Subscription to the #on-call alert thread', hEmptyT: 'Nothing to hand off', hEmptyD: 'Night Watch has no tasks, schedules or subscriptions, so you can go straight to the next step.',
      aT: 'Access and budget', aD: 'These permissions are revoked at execution. Revoking cannot be undone; rehiring needs a fresh grant.', willStop: 'Will stop on execution', must: 'Required', a1: 'Revoke GitHub read/write token (atlas-core)', a2: 'Revoke CI read-only credential', a3: 'Remove from 3 channels', a4: 'Stop heartbeat and all schedules', a5: 'Release today’s ¥44.0 budget back to Engineering', keep: 'Keep a read-only account for 7 days for traceability', keepD: 'Read-only, cannot take any action, revoked automatically after 7 days',
      kT: 'Export knowledge', kD: 'Exported content stays usable by the organization after the agent leaves. Private memory is deleted once the archive period ends.', k1: 'Charter and version history (v1–v2)', k2: '17 memory facts with sources', k3: '42 ledger entries', k4: 'Scorecard and hidden-test results (reviewer only)', fmt: 'Format', fmtJ: 'JSON', fmtM: 'Markdown', to: 'Save to', toSp: 'Engineering shared space', toDl: 'Download only', toOrg: 'Merge into organization memory without personal identifiers', toOrgD: 'Other agents can then learn from this experience',
      cT: 'Confirm offboarding', cD: 'Review the changes below. You can rehire within 30 days of archiving.', rev: 'Reversible', irrev: 'Not reversible', rv1: 'Profile and charter are archived for 30 days and can be rehired in one click', rv2: 'Exported knowledge files stay in the shared space', iv1: 'All credentials and tokens are revoked immediately', iv2: 'Today’s budget is released and cannot be taken back', iv3: 'After 30 days private memory and the ledger are deleted permanently', typeT: 'Type {n} to confirm', typePh: '{n}', typeErr: 'The name does not match', run: 'Confirm and offboard', sum: 'Summary', sumR: 'Reason', sumH: 'Hand-offs', sumA: 'Access revoked', sumK: 'Exports', sumOn: '{n}', sumNone: 'None',
      xT: 'Offboarding in progress', xD: 'Keep this page open. Every step is written to the audit ledger.', xS1: 'Hand off {n} unfinished items', xS2: 'Revoke access and credentials', xS3: 'Export knowledge to the Engineering shared space', xS4: 'Release budget and stop the heartbeat', xS5: 'Archive the profile', st_wait: 'Waiting', st_run: 'Running', st_ok: 'Done', st_fail: 'Failed', failT: '“Revoke access and credentials” failed', failD: 'The CI credential service timed out. The GitHub token is revoked; the CI credential is still valid. Later steps are paused, not skipped.', retry: 'Retry this step', retried: 'Retried, credentials revoked', skipT: 'The remaining steps continue after this one succeeds', pauseNote: 'Paused',
      dT: '{n} has left', dD: 'Every step is complete and the receipt is in the audit ledger.', rc: 'Receipt', rcId: 'Receipt ID', rcAt: 'Completed', rcBy: 'Performed by', rcBy2: 'Lin Zhixia', rcAt2: 'Nov 16, 13:42', arch: 'Archived until Dec 16', archD: 'You can rehire within 30 days; after that private memory and the ledger are deleted permanently.', rehire: 'Rehire', rehired: 'Rehire requisition created from the original charter', dl: 'Download receipt', dled: 'Receipt generated (demo)', toList: 'Back to requisitions', undoNote: 'Undo window',
      errT: 'Could not load offboarding', errD: 'The connection was interrupted; nothing was changed.', retryL: 'Retry', reloaded: 'Reloaded'
    }
  });
  SC.css('off', [
    '.ofb{max-width:1120px;margin:0 auto;padding:20px 32px 64px}',
    '.ofb-demo{display:flex;align-items:center;gap:8px;overflow:auto;scrollbar-width:none;padding-bottom:20px}.ofb-demo>span{font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}.ofb-demo .seg>button{white-space:nowrap}',
    '.ofb-hd{display:flex;gap:12px;align-items:center;padding-bottom:24px}.ofb-hd .av{--s:40px;font-size:16px}.ofb-hd h1{font-size:20px;line-height:28px;font-weight:600}.ofb-hd p{font-size:12px;color:var(--dsw-alias-label-tertiary)}',
    '.ofb-cols{display:grid;grid-template-columns:200px minmax(0,1fr) 280px;gap:0 32px;align-items:start}.ofb-cols.one{grid-template-columns:200px minmax(0,1fr)}.ofb-cols.nostep{grid-template-columns:minmax(0,1fr)}',
    /* vertical stepper: one hairline spine, StateDot per step */
    '.ofb-stp{list-style:none;margin:0;padding:0;position:relative}.ofb-sp{position:relative;padding-bottom:4px}.ofb-sp:not(:last-child)::before{content:"";position:absolute;left:11.25px;top:30px;bottom:-6px;border-left:1px solid var(--dsw-alias-border-l4)}.ofb-sp.is-done:not(:last-child)::before{border-left-color:var(--dsw-alias-state-success-primary)}',
    '.ofb-sp>button{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:12px;width:100%;min-height:36px;padding:2px 4px;border-radius:var(--dsw-radius-sm);font-size:14px;line-height:22px;color:var(--dsw-alias-label-tertiary)}.ofb-sp>button.can{cursor:pointer}.ofb-sp>button.can:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.ofb-sp>button:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:1px}.ofb-sp.is-cur>button{color:var(--dsw-alias-label-primary);font-weight:500}.ofb-sp.is-done>button{color:var(--dsw-alias-label-secondary)}',
    '.ofb-mk{width:16px;height:16px;margin:0 2px;display:grid;place-items:center;flex:none;border-radius:50%;background:var(--dsw-alias-bg-base)}.ofb-mk .dot{width:8px;height:8px}.ofb-sp.is-cur .ofb-mk .dot{background:var(--dsw-alias-brand-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-brand-accent) 22%,transparent)}.ofb-mk .ic{width:16px;height:16px;color:var(--dsw-alias-state-success-primary);stroke-width:1.75}',
    '.ofb-mob{display:none;gap:8px;padding-bottom:16px}.ofb-mob .t{display:flex;justify-content:space-between;font-size:12px;color:var(--dsw-alias-label-tertiary)}.ofb-mob .t b{font-weight:500;color:var(--dsw-alias-label-primary);font-size:14px}',
    '.ofb-main{min-width:0;padding-left:32px;border-left:var(--dsx-hairline) solid var(--dsw-alias-border-l2);display:grid;gap:0;align-content:start}.ofb-cols.nostep .ofb-main{padding-left:0;border-left:0}.ofb-main>header h2{font-size:16px;line-height:24px;font-weight:600}.ofb-main>header p{font-size:13px;color:var(--dsw-alias-label-tertiary);margin-top:2px}.ofb-main>header{padding-bottom:8px}',
    '.ofb-sec{padding-top:20px;display:grid;gap:12px}.ofb-sec h3{font-size:14px;line-height:22px;font-weight:500}.ofb .row__title{white-space:normal}.ofb .row__sub{white-space:normal}.ofb .row .ic.ok{color:var(--dsw-alias-state-success-primary)}.ofb .row .ic.no{color:var(--dsw-alias-state-error-primary)}',
    '.ofb-rc{cursor:pointer;align-items:flex-start}.ofb-rc input{position:absolute;opacity:0;pointer-events:none}.ofb-rc .radio{width:16px;height:16px;border-radius:50%;corner-shape:round;box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l4);flex:none;margin-top:3px}.ofb-rc input:checked~.radio{box-shadow:inset 0 0 0 5px var(--dsw-alias-brand-accent)}.ofb-rc input:focus-visible~.radio{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}',
    '.ofb-it{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,220px);gap:12px;align-items:center}.ofb-it .t{display:flex;gap:8px;align-items:center;min-width:0}.ofb-it .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.ofb-bk{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.ofb-err{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--dsw-alias-state-error-primary)}.ofb-okt{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--dsw-alias-state-success-primary)}',
    '.ofb-chk{width:16px;height:16px;accent-color:var(--dsw-alias-brand-accent);margin:0;flex:none}.ofb-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;padding-top:20px}',
    '.ofb-ft{display:flex;gap:8px;align-items:center;padding-top:24px}.ofb-ft .sp{flex:1}',
    '.ofb-side{padding-left:0;position:sticky;top:0;border-left:var(--dsx-hairline) solid var(--dsw-alias-border-l2);padding-left:24px;display:grid;gap:16px}.ofb-pv{display:flex;gap:10px;align-items:center}.ofb-pv small{display:block;font-size:12px;color:var(--dsw-alias-label-tertiary)}.ofb-pv b{font-weight:500}.ofb-side h3{font-size:12px;font-weight:500;color:var(--dsw-alias-label-tertiary)}.ofb-hint{display:flex;gap:6px;align-items:flex-start;font-size:12px;color:var(--dsw-alias-label-tertiary)}',
    '.ofb-xs.row{min-height:44px}.ofb-xs .mk{width:16px;height:16px;display:grid;place-items:center;flex:none}.ofb-xs .mk .dot{width:8px;height:8px}.ofb-xs.is-run .mk .dot{background:var(--dsw-alias-brand-accent)}.ofb-xs.is-wait .row__title{color:var(--dsw-alias-label-tertiary)}.ofb-spin{width:14px;height:14px;border-radius:50%;border:1.5px solid var(--dsw-alias-bg-multi-select);border-top-color:var(--dsw-alias-brand-accent);animation:ofbspin .8s linear infinite}@keyframes ofbspin{to{transform:rotate(360deg)}}',
    '.ofb-done{display:grid;gap:4px;padding-bottom:8px}.ofb-done .ic--lg{color:var(--dsw-alias-state-success-primary)}.ofb-done h2{font-size:20px;line-height:28px;font-weight:600;margin-top:8px}.ofb-done p{color:var(--dsw-alias-label-secondary);max-width:60ch}',
    '.ofb-st{display:grid;place-items:center;min-height:360px}',
    '@media (max-width:1100px){.ofb-cols,.ofb-cols.one{grid-template-columns:200px minmax(0,1fr)}.ofb-side{grid-column:1 / -1;position:static;border-left:0;padding:24px 0 0;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);margin-top:24px}}',
    '@media (max-width:760px){.ofb{padding:16px 16px 48px}.ofb-cols,.ofb-cols.one{grid-template-columns:minmax(0,1fr)}.ofb-stp{display:none}.ofb-mob{display:grid}.ofb-main{padding-left:0;border-left:0}.ofb-2,.ofb-it{grid-template-columns:minmax(0,1fr)}.ofb .row,.ofb button.row{min-height:44px}.ofb-ft{flex-wrap:wrap}}'
  ].join(''));

  var STEPS = ['s1', 's2', 's3', 's4', 's5'];
  var DESTS = [['', 'pick'], ['gu', 'toGu'], ['chen', 'toChen'], ['al', 'toAl'], ['arc', 'toArc'], ['cancel', 'toCancel']];
  function tag(text, tone, dot) { return '<span class="tag' + (tone ? ' tag--' + tone : '') + '">' + (dot ? '<i class="dot dot--' + dot + '"></i>' : '') + esc(text) + '</span>'; }
  function emptyBlock(icon, title, desc, btn) { return '<div class="empty">' + I(icon, 20) + '<div class="t-title">' + esc(title) + '</div><div class="t-meta">' + esc(desc) + '</div>' + (btn || '') + '</div>'; }
  function sw(attr, on, label) { return '<button class="switch" type="button" role="switch" ' + attr + ' aria-checked="' + !!on + '" aria-label="' + esc(label) + '"></button>'; }
  function radioRow(name, val, on, title, sub) { return '<label class="row ofb-rc row--link"><input type="radio" name="' + name + '" value="' + val + '"' + (on ? ' checked' : '') + '><span class="radio" aria-hidden="true"></span><span class="row__main"><span class="row__title">' + esc(title) + '</span>' + (sub ? '<span class="row__sub">' + esc(sub) + '</span>' : '') + '</span></label>'; }

  SC.register({
    id: 'workforce-offboarding', group: 'workforce', icon: 'log-out', title: { zh: '离职流程', en: 'Offboarding' },
    desc: { zh: '分步向导预览：交接、导出、撤销权限；含执行失败与重试、回执、归档与重新雇用', en: 'Stepper wizard preview: hand-offs, export, revoking access; execution failure and retry, receipt, archive and rehire' }, keywords: 'offboarding wizard handoff export revoke archive rehire retry receipt',
    render: function (el) {
      var mode = 'wiz', step = 0, maxStep = 0, content, reason = '', note = '', when = 'drain', items, keep = false, ks = { k1: true, k2: true, k3: true, k4: false }, fmt = 'md', to = 'sp', org = true, typed = '', tried = {}, exec = null, timers = [], rehired = false;
      function resetItems() { items = [['o1', 'task'], ['o2', 'task'], ['o3', 'sched'], ['o4', 'thread']].map(function (x, i) { return { id: i, k: x[0], ty: x[1], dest: '' }; }); if (mode === 'none') items = []; }
      resetItems();
      function later(fn, ms) { var t = setTimeout(fn, ms); timers.push(t); return t; }
      function clear() { timers.forEach(clearTimeout); timers = []; }
      function missing() { return items.filter(function (x) { return !x.dest; }).length; }
      function stepOk(n) {
        if (n === 0) return !!reason && (reason !== 'r4' || note.trim().length > 0);
        if (n === 1) return missing() === 0;
        return true;
      }
      function summaryHTML() {
        var nk = Object.keys(ks).filter(function (k) { return ks[k]; }).length, rs = reason ? S(reason) : '—';
        return '<aside class="ofb-side" aria-label="' + esc(S('sum')) + '"><div class="ofb-pv"><span class="av av--agent av--lg" role="img" aria-label="' + esc(S('name')) + '">' + esc(S('name').charAt(0)) + '</span><div><b>' + esc(S('name')) + '</b><small>' + esc(S('role')) + '</small></div></div><div><h3 style="padding-bottom:8px">' + esc(S('sum')) + '</h3><dl class="kv"><dt>' + esc(S('sumR')) + '</dt><dd>' + esc(rs) + '</dd><dt>' + esc(S('when')) + '</dt><dd>' + esc(S(when === 'now' ? 'wNow' : 'wDrain')) + '</dd><dt>' + esc(S('sumH')) + '</dt><dd class="num">' + (items.length ? (items.length - missing()) + ' / ' + items.length : esc(S('sumNone'))) + '</dd><dt>' + esc(S('sumA')) + '</dt><dd class="num">' + (keep ? 4 : 5) + '</dd><dt>' + esc(S('sumK')) + '</dt><dd class="num">' + nk + '</dd></dl></div>' + (step < 4 ? '<div class="ofb-hint">' + I('info', 12) + esc(S('preview')) + '</div>' : '') + '</aside>';
      }
      function stepperHTML() {
        var cur = mode === 'wiz' || mode === 'none' ? step : 5;
        var h = '<ol class="ofb-stp" aria-label="' + esc(S('title')) + '">' + STEPS.map(function (k, i) {
          var done = i < cur || mode === 'done', isCur = i === cur && (mode === 'wiz' || mode === 'none'), can = (mode === 'wiz' || mode === 'none') && i < step && i <= maxStep;
          return '<li class="ofb-sp' + (done ? ' is-done' : '') + (isCur ? ' is-cur' : '') + '"' + (isCur ? ' aria-current="step"' : '') + '><button type="button" class="' + (can ? 'can' : '') + '" data-goto="' + i + '"' + (can ? '' : ' tabindex="-1" aria-disabled="true"') + '><span class="ofb-mk">' + (done ? I('check-circle', 16) : '<i class="dot"></i>') + '</span><span>' + esc(S(k)) + '</span></button></li>';
        }).join('') + '</ol>';
        var pct = mode === 'wiz' || mode === 'none' ? (step + 1) * 20 : 100;
        h += '<div class="ofb-mob"><div class="t"><span>' + esc(mode === 'wiz' || mode === 'none' ? S('stepOf', { a: step + 1, b: 5 }) : S('s6')) + '</span><b>' + esc(S(mode === 'wiz' || mode === 'none' ? STEPS[step] : 's6')) + '</b></div><div class="bar" role="progressbar" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + pct + '%"></i></div></div>';
        return h;
      }
      function s1HTML() {
        var e = tried[0] && !stepOk(0);
        return '<header><h2>' + esc(S('reasonT', { n: S('name') })) + '</h2></header><div class="ofb-sec"><div class="rows" role="radiogroup" aria-label="' + esc(S('s1')) + '"' + (e ? ' aria-describedby="ofb-re"' : '') + '>' + ['r1', 'r2', 'r3', 'r4'].map(function (r) { return radioRow('ofb-r', r, reason === r, S(r), S(r + 'd')); }).join('') + '</div>' +
          '<div class="field"><label for="ofb-note">' + esc(S('note')) + '</label><textarea class="textarea" id="ofb-note" rows="3" placeholder="' + esc(S('notePh')) + '"' + (e && reason === 'r4' && !note.trim() ? ' aria-invalid="true"' : '') + '>' + esc(note) + '</textarea>' + (e ? '<div class="ofb-err" id="ofb-re">' + I('alert-triangle', 12) + esc(S('noteReq')) + '</div>' : '') + '</div></div>' +
          '<div class="ofb-sec"><h3>' + esc(S('when')) + '</h3><div class="rows" role="radiogroup" aria-label="' + esc(S('when')) + '">' + [['drain', 'wDrain', 'wDrainD'], ['now', 'wNow', 'wNowD']].map(function (w) { return radioRow('ofb-w', w[0], when === w[0], S(w[1]), S(w[2])); }).join('') + '</div></div>';
      }
      function s2HTML() {
        var miss = missing(), e = tried[1] && miss;
        if (!items.length) return '<header><h2>' + esc(S('hT')) + '</h2></header>' + emptyBlock('check-circle', S('hEmptyT'), S('hEmptyD'));
        return '<header><h2>' + esc(S('hT')) + '</h2><p>' + esc(S('hD')) + '</p></header><div class="ofb-sec"><div class="ofb-bk"><h3 style="flex:1">' + esc(S('open')) + ' · ' + items.length + '</h3><button class="btn btn--sm btn--outline" type="button" data-bulk>' + I('users', 14) + esc(S('bulk')) + '</button></div><div class="rows">' + items.map(function (x) {
          return '<div class="row ofb-it"><div class="t">' + tag(S('ty_' + x.ty), 'outline') + '<span class="n">' + esc(S(x.k)) + '</span></div><select class="select" data-dest="' + x.id + '" aria-label="' + esc(S('dest') + ': ' + S(x.k)) + '"' + (e && !x.dest ? ' aria-invalid="true"' : '') + '>' + DESTS.map(function (d) { return '<option value="' + d[0] + '"' + (x.dest === d[0] ? ' selected' : '') + '>' + esc(S(d[1])) + '</option>'; }).join('') + '</select></div>';
        }).join('') + '</div>' + (e ? '<div class="ofb-err" role="alert">' + I('alert-triangle', 12) + esc(S('hErr', { n: miss })) + '</div>' : !miss ? '<div class="ofb-okt">' + I('check-circle', 12) + esc(S('hOk')) + '</div>' : '') + '</div>';
      }
      function s3HTML() {
        var rows = ['a1', 'a2', 'a3', 'a4', 'a5'];
        return '<header><h2>' + esc(S('aT')) + '</h2><p>' + esc(S('aD')) + '</p></header><div class="ofb-sec"><h3>' + esc(S('willStop')) + '</h3><div class="rows">' + rows.map(function (a) { return '<div class="row">' + I(a === 'a5' ? 'wallet' : a === 'a4' ? 'heartbeat' : a === 'a3' ? 'hash' : 'key', 16) + '<span class="row__main"><span class="row__title" style="font-weight:400">' + esc(S(a)) + '</span></span>' + tag(S('must'), 'outline') + '</div>'; }).join('') + '</div><div class="row" style="border-top:0"><span class="row__main"><span class="row__title">' + esc(S('keep')) + '</span><span class="row__sub">' + esc(S('keepD')) + '</span></span>' + sw('data-keep', keep, S('keep')) + '</div></div>';
      }
      function s4HTML() {
        return '<header><h2>' + esc(S('kT')) + '</h2><p>' + esc(S('kD')) + '</p></header><div class="ofb-sec"><div class="rows" role="group" aria-label="' + esc(S('kT')) + '">' + ['k1', 'k2', 'k3', 'k4'].map(function (k) { return '<label class="row row--link"><input class="ofb-chk" type="checkbox" data-k="' + k + '"' + (ks[k] ? ' checked' : '') + '><span class="row__main"><span class="row__title" style="font-weight:400">' + esc(S(k)) + '</span></span></label>'; }).join('') + '</div></div><div class="ofb-2"><div class="field"><label for="ofb-fmt">' + esc(S('fmt')) + '</label><select class="select" id="ofb-fmt"><option value="md"' + (fmt === 'md' ? ' selected' : '') + '>' + esc(S('fmtM')) + '</option><option value="json"' + (fmt === 'json' ? ' selected' : '') + '>' + esc(S('fmtJ')) + '</option></select></div><div class="field"><label for="ofb-to">' + esc(S('to')) + '</label><select class="select" id="ofb-to"><option value="sp"' + (to === 'sp' ? ' selected' : '') + '>' + esc(S('toSp')) + '</option><option value="dl"' + (to === 'dl' ? ' selected' : '') + '>' + esc(S('toDl')) + '</option></select></div></div><div class="rows" style="margin-top:20px"><div class="row"><span class="row__main"><span class="row__title">' + esc(S('toOrg')) + '</span><span class="row__sub">' + esc(S('toOrgD')) + '</span></span>' + sw('data-org', org, S('toOrg')) + '</div></div>';
      }
      function s5HTML() {
        var ok = typed.trim() === S('name'), e = tried[4] && !ok;
        function list(items_, ic, cls) { return '<div class="rows">' + items_.map(function (k) { return '<div class="row">' + I(ic, 16).replace('class="', 'class="' + cls + ' ') + '<span class="row__main"><span class="row__title" style="font-weight:400">' + esc(S(k)) + '</span></span></div>'; }).join('') + '</div>'; }
        return '<header><h2>' + esc(S('cT')) + '</h2><p>' + esc(S('cD')) + '</p></header><div class="ofb-sec"><h3>' + esc(S('rev')) + '</h3>' + list(['rv1', 'rv2'], 'check', 'ok') + '</div><div class="ofb-sec"><h3>' + esc(S('irrev')) + '</h3>' + list(['iv1', 'iv2', 'iv3'], 'x', 'no') + '</div><div class="notice notice--bad" style="margin-top:20px">' + I('alert-triangle', 16) + '<span>' + esc(S('irrev')) + '</span></div><div class="field" style="margin-top:16px"><label for="ofb-type">' + esc(S('typeT', { n: S('name') })) + '</label><input class="input" id="ofb-type" value="' + esc(typed) + '" placeholder="' + esc(S('typePh', { n: S('name') })) + '" autocomplete="off"' + (e ? ' aria-invalid="true" aria-describedby="ofb-type-e"' : '') + '>' + (e ? '<div class="ofb-err" id="ofb-type-e">' + I('alert-triangle', 12) + esc(S('typeErr')) + '</div>' : '') + '</div>';
      }
      var EXS = ['xS1', 'xS2', 'xS3', 'xS4', 'xS5'];
      var XTONE = { ok: 'ok', run: 'info', fail: 'bad', wait: '' };
      function execHTML() {
        var ex = exec, failed = ex.st.indexOf('fail') >= 0, h = '<header><h2>' + esc(S('xT')) + '</h2><p>' + esc(S('xD')) + '</p></header>';
        if (failed) h += '<div class="notice notice--bad" role="alert" style="margin:12px 0">' + I('alert-triangle', 16) + '<div class="grow"><b style="font-weight:500">' + esc(S('failT')) + '</b><div class="c-2">' + esc(S('failD')) + '</div></div><button class="btn btn--sm btn--outline" type="button" data-xretry>' + I('refresh', 14) + esc(S('retry')) + '</button></div>';
        h += '<div class="rows" role="list" aria-live="polite" style="margin-top:8px">' + EXS.map(function (k, i) {
          var st = ex.st[i], lbl = k === 'xS1' ? S(k, { n: items.length }) : S(k), mk = st === 'ok' ? I('check-circle', 16).replace('class="', 'class="c-ok ') : st === 'run' ? '<span class="ofb-spin" aria-hidden="true"></span>' : st === 'fail' ? '<i class="dot dot--bad"></i>' : '<i class="dot"></i>';
          return '<div class="row ofb-xs is-' + st + '" role="listitem"><span class="mk">' + mk + '</span><span class="row__main"><span class="row__title">' + esc(lbl) + '</span></span>' + tag(S(st === 'wait' && failed ? 'pauseNote' : 'st_' + st), XTONE[st]) + '</div>';
        }).join('') + '</div>';
        var pct = Math.round(ex.st.filter(function (s) { return s === 'ok'; }).length / 5 * 100);
        return h + '<div class="bar bar--' + (failed ? 'bad' : 'acc') + '" role="progressbar" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100" style="margin-top:16px"><i style="width:' + pct + '%' + (failed ? ';background:var(--dsw-alias-state-error-primary)' : '') + '"></i></div>' + (failed ? '<div class="t-meta" style="margin-top:8px">' + esc(S('skipT')) + '</div>' : '');
      }
      function doneHTML() {
        return '<div class="ofb-done">' + I('check-circle', 20, 'ic--lg') + '<h2>' + esc(S('dT', { n: S('name') })) + '</h2><p>' + esc(S('dD')) + '</p></div><dl class="kv" style="margin-top:16px"><dt>' + esc(S('rcId')) + '</dt><dd class="num mono">OFF-2026-1116-03</dd><dt>' + esc(S('rcAt')) + '</dt><dd>' + esc(S('rcAt2')) + '</dd><dt>' + esc(S('rcBy')) + '</dt><dd>' + esc(S('rcBy2')) + '</dd></dl><div class="notice" style="margin:20px 0">' + I('archive', 16) + '<div><b style="font-weight:500">' + esc(S('arch')) + '</b><div class="c-2">' + esc(S('archD')) + '</div></div></div><div class="ofb-bk"><button class="btn btn--primary" type="button" data-rehire' + (rehired ? ' disabled' : '') + '>' + I('refresh', 14) + esc(S('rehire')) + '</button><button class="btn btn--outline" type="button" data-dl>' + I('download', 14) + esc(S('dl')) + '</button><button class="btn btn--ghost" type="button" data-go="workforce">' + esc(S('toList')) + '</button></div>';
      }
      function footHTML() {
        var last = step === 4;
        return '<div class="ofb-ft"><button class="btn btn--ghost" type="button" data-cancel>' + esc(S('cancel')) + '</button><span class="sp"></span>' + (step > 0 ? '<button class="btn btn--outline" type="button" data-prev>' + I('chevron-left', 14) + esc(S('back')) + '</button>' : '') + (last ? '<button class="btn btn--danger-solid" type="button" data-run>' + esc(S('run')) + '</button>' : '<button class="btn btn--primary" type="button" data-next>' + esc(S('next')) + I('chevron-right', 14) + '</button>') + '</div>';
      }
      function view() {
        var segs = [['wiz', 'sWiz'], ['retry', 'sRetry'], ['done', 'sDone'], ['loading', 'sLoad'], ['none', 'sNone'], ['error', 'sErr']];
        var h = '<div class="ofb"><div class="ofb-demo"><span>' + esc(S('demo')) + '</span><div class="seg" role="group" aria-label="' + esc(S('demo')) + '">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0] || (mode === 'exec' && s[0] === 'retry')) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div>';
        h += '<div class="ofb-hd"><span class="av av--agent av--xl" role="img" aria-label="' + esc(S('name')) + '">' + esc(S('name').charAt(0)) + '</span><div><h1>' + esc(S('crumb')) + ' · ' + esc(S('name')) + '</h1><p>' + esc(S('role')) + '</p></div></div>';
        if (mode === 'loading') h += '<div aria-busy="true" style="display:grid;gap:12px"><span class="skel" style="height:20px;width:240px"></span><span class="skel" style="height:44px"></span><span class="skel" style="height:44px"></span><span class="skel" style="height:44px"></span></div>';
        else if (mode === 'error') h += '<div class="ofb-st">' + emptyBlock('alert-triangle', S('errT'), S('errD'), '<button class="btn btn--outline" type="button" data-retry>' + I('refresh', 14) + esc(S('retryL')) + '</button>') + '</div>';
        else {
          var wizish = mode === 'wiz' || mode === 'none';
          h += '<div class="ofb-cols' + (wizish ? '' : ' one') + '">' + '<div>' + stepperHTML() + '</div><div class="ofb-main" id="ofb-main">';
          if (wizish) h += [s1HTML, s2HTML, s3HTML, s4HTML, s5HTML][step]() + footHTML();
          else if (mode === 'retry' || mode === 'exec') h += execHTML();
          else h += doneHTML();
          h += '</div>' + (wizish ? summaryHTML() : '') + '</div>';
        }
        content.innerHTML = h + '</div>';
      }
      function rerender(f) { var sc = content.scrollTop; view(); content.scrollTop = sc; if (f) { var n = $(f, content); if (n) n.focus(); } }
      function runExec(failAt) {
        clear(); exec = { st: ['wait', 'wait', 'wait', 'wait', 'wait'], failAt: failAt }; mode = 'exec'; rerender();
        (function go(i) {
          if (!exec) return;
          if (i >= 5) { later(function () { mode = 'done'; exec = null; rerender(); SC.toast({ title: S('dT', { n: S('name') }), tone: 'success' }); }, 500); return; }
          exec.st[i] = 'run'; rerender();
          later(function () { if (exec.failAt === i) { exec.st[i] = 'fail'; rerender(); return; } exec.st[i] = 'ok'; rerender(); go(i + 1); }, i === 2 ? 1100 : 750);
        })(0);
      }
      function setMode(m) {
        clear(); exec = null; tried = {}; typed = '';
        if (m === 'retry') { resetItems(); items.forEach(function (x, i) { x.dest = i === 0 ? 'gu' : i === 1 ? 'chen' : i === 2 ? 'arc' : 'cancel'; }); reason = 'r1'; step = 4; maxStep = 4; runExec(1); return; }
        if (m === 'done') { mode = 'done'; rerender(); return; }
        mode = m; if (m === 'none') { items = []; step = 1; maxStep = 1; reason = reason || 'r1'; } else if (m === 'wiz') { resetItems(); step = 0; maxStep = 0; reason = ''; note = ''; } rerender();
      }
      function refreshSide() { var s = $('.ofb-side', content); if (s) s.outerHTML = summaryHTML(); }

      content = SC.mountShell(el, { active: 'workforce', title: S('title'), crumbs: '<span class="c-3">' + esc(S('title')) + '</span> <span class="c-3">/</span> ' + esc(S('crumb')) });
      view();

      el.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b || !content.contains(b)) return;
        if (b.dataset.m) { setMode(b.dataset.m); return; }
        if (b.dataset.go) { SC.go(b.dataset.go); return; }
        if (b.hasAttribute('data-retry')) { setMode('wiz'); SC.toast({ title: S('reloaded'), tone: 'success' }); return; }
        if (b.hasAttribute('data-keep')) { keep = !keep; b.setAttribute('aria-checked', keep); refreshSide(); return; }
        if (b.hasAttribute('data-org')) { org = !org; b.setAttribute('aria-checked', org); return; }
        if (b.dataset.goto != null && b.getAttribute('aria-disabled') !== 'true') { step = +b.dataset.goto; rerender(); return; }
        if (b.hasAttribute('data-next')) { tried[step] = true; if (!stepOk(step)) { rerender(); var inv = $('[aria-invalid="true"],.ofb-rc input', content); if (inv) inv.focus(); return; } step++; maxStep = Math.max(maxStep, step); rerender(); var hh = $('#ofb-main h2', content); if (hh) { hh.tabIndex = -1; hh.focus(); } return; }
        if (b.hasAttribute('data-prev')) { step--; rerender(); var h2 = $('#ofb-main h2', content); if (h2) { h2.tabIndex = -1; h2.focus(); } return; }
        if (b.hasAttribute('data-cancel')) { setMode('wiz'); SC.toast({ title: S('cancelDone'), tone: 'info' }); return; }
        if (b.hasAttribute('data-bulk')) { items.forEach(function (x) { x.dest = 'gu'; }); rerender('[data-bulk]'); return; }
        if (b.hasAttribute('data-run')) { tried[4] = true; if (typed.trim() !== S('name')) { rerender('#ofb-type'); return; } runExec(-1); return; }
        if (b.hasAttribute('data-xretry')) { exec.failAt = -1; var i = exec.st.indexOf('fail'); exec.st[i] = 'run'; rerender(); later(function () { exec.st[i] = 'ok'; rerender(); SC.toast({ title: S('retried'), tone: 'success' }); (function go(j) { if (j >= 5) { later(function () { mode = 'done'; exec = null; rerender(); }, 500); return; } exec.st[j] = 'run'; rerender(); later(function () { exec.st[j] = 'ok'; rerender(); go(j + 1); }, 700); })(i + 1); }, 900); return; }
        if (b.hasAttribute('data-rehire')) { rehired = true; rerender(); SC.toast({ title: S('rehired'), tone: 'success', action: { label: S('toList'), onClick: function () { SC.go('workforce'); } } }); return; }
        if (b.hasAttribute('data-dl')) SC.toast({ title: S('dled'), tone: 'info' });
      });
      el.addEventListener('change', function (e) {
        var t = e.target;
        if (t.name === 'ofb-r') { reason = t.value; rerender('input[name="ofb-r"]:checked'); }
        else if (t.name === 'ofb-w') { when = t.value; rerender('input[name="ofb-w"]:checked'); }
        else if (t.dataset.dest != null) { items[+t.dataset.dest].dest = t.value; rerender('[data-dest="' + t.dataset.dest + '"]'); }
        else if (t.dataset.k) { ks[t.dataset.k] = t.checked; refreshSide(); }
        else if (t.id === 'ofb-fmt') fmt = t.value; else if (t.id === 'ofb-to') to = t.value;
      });
      el.addEventListener('input', function (e) { var t = e.target; if (t.id === 'ofb-note') note = t.value; else if (t.id === 'ofb-type') { typed = t.value; } });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.id === 'ofb-type') { e.preventDefault(); var r = $('[data-run]', content); if (r) r.click(); } });
      return function () { clear(); };
    }
  });
})();
