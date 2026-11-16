/* Inbox triage: j/k move, a accept/approve, r reject/reply, e done, h snooze, x select, z undo, ? help. All state is live. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('ib', {
    zh: {
      title: '收件箱', tabP: '优先', tabA: '全部', tabS: '已推迟', tabD: '已完成', filter: '筛选', empty: '收件箱已清零', emptyD: '没有需要你处理的内容。智能体在后台继续工作，有新的审批会第一时间出现在这里。', emptyS: '没有推迟的项目', emptyDn: '还没有完成的项目', pick: '选择一项以查看详情', pickD: '用 J / K 在列表中移动',
      help: '键盘快捷键', hMove: '上一项 / 下一项', hA: '批准 / 接受', hR: '拒绝 / 回复', hE: '标记完成', hH: '推迟到明天', hX: '选择多项', hZ: '撤销上一步', hSel: '全选当前列表',
      t_approval: '审批', t_mention: '提及', t_blocker: '阻塞', t_review: '评审', t_alert: '提醒', t_digest: '摘要',
      a_approval: '批准', r_approval: '拒绝', a_mention: '知悉', r_mention: '回复', a_blocker: '我来处理', r_blocker: '重新指派', a_review: '通过', r_review: '请求更改', a_alert: '确认', r_alert: '静音来源', a_digest: '已读', r_digest: '转为任务',
      res_approval: '已批准', rr_approval: '已拒绝', res_mention: '已知悉', rr_mention: '已回复', res_blocker: '已接手', rr_blocker: '已重新指派', res_review: '已通过', rr_review: '已请求更改', res_alert: '已确认', rr_alert: '已静音', res_digest: '已读', rr_digest: '已转为任务', res_done: '已完成', res_snooze: '已推迟到明天 09:00',
      undo: '撤销', undone: '已撤销', done: '完成', snooze: '推迟', sel: '已选 {n} 项', clear: '取消选择', bulkDone: '全部完成', bulkSnooze: '全部推迟',
      why: '为什么', evidence: '依据', scope: '范围', cost: '成本', rev: '可撤回', no: '否', yes: '是', rule: '触发规则', timeline: '时间线', reply: '回复…', send: '发送', priority: '优先', now: '刚刚', back: '返回', counts: '{n} 项待处理', zero: '0 项待处理'
    },
    en: {
      title: 'Inbox', tabP: 'Priority', tabA: 'All', tabS: 'Snoozed', tabD: 'Done', filter: 'Filter', empty: 'Inbox zero', emptyD: 'Nothing needs you. Agents keep working in the background and new approvals appear here first.', emptyS: 'Nothing snoozed', emptyDn: 'Nothing done yet', pick: 'Select an item to see details', pickD: 'Use J / K to move through the list',
      help: 'Keyboard shortcuts', hMove: 'Previous / next', hA: 'Approve / accept', hR: 'Reject / reply', hE: 'Mark done', hH: 'Snooze until tomorrow', hX: 'Select several', hZ: 'Undo last action', hSel: 'Select all in list',
      t_approval: 'Approval', t_mention: 'Mention', t_blocker: 'Blocker', t_review: 'Review', t_alert: 'Alert', t_digest: 'Digest',
      a_approval: 'Approve', r_approval: 'Reject', a_mention: 'Acknowledge', r_mention: 'Reply', a_blocker: 'I’ll take it', r_blocker: 'Reassign', a_review: 'Approve', r_review: 'Request changes', a_alert: 'Acknowledge', r_alert: 'Mute source', a_digest: 'Mark read', r_digest: 'Make task',
      res_approval: 'Approved', rr_approval: 'Rejected', res_mention: 'Acknowledged', rr_mention: 'Replied', res_blocker: 'Taken over', rr_blocker: 'Reassigned', res_review: 'Approved', rr_review: 'Changes requested', res_alert: 'Acknowledged', rr_alert: 'Muted', res_digest: 'Read', rr_digest: 'Made a task', res_done: 'Done', res_snooze: 'Snoozed until tomorrow 09:00',
      undo: 'Undo', undone: 'Undone', done: 'Done', snooze: 'Snooze', sel: '{n} selected', clear: 'Clear', bulkDone: 'Mark all done', bulkSnooze: 'Snooze all',
      why: 'Why', evidence: 'Evidence', scope: 'Scope', cost: 'Cost', rev: 'Reversible', no: 'No', yes: 'Yes', rule: 'Triggering rule', timeline: 'Timeline', reply: 'Reply…', send: 'Send', priority: 'Priority', now: 'Just now', back: 'Back', counts: '{n} to handle', zero: 'Nothing to handle'
    }
  });
  var D = [
    { id: 1, type: 'approval', pri: 1, who: ['阿澜', 'Alan'], agent: 1, time: ['2 分钟前', '2m'], ti: ['请求发送续约合同给 3 位客户', 'Wants to send the renewal contract to 3 customers'], sn: ['基于规则“续约率低于 90%”触发，合同已由法务模板生成。', 'Triggered by “renewal rate below 90%”; the contract comes from the legal template.'], scope: ['3 位客户', '3 customers'], cost: '¥ 0.00', rev: 0, rule: ['R-12 续约挽留', 'R-12 Renewal save'], ev: [['CRM · 续约率报表', 'CRM · renewal report'], ['合同模板 v4', 'Contract template v4'], ['客户名单（3）', 'Customer list (3)']] },
    { id: 2, type: 'approval', pri: 1, who: ['夜巡', 'Night Watch'], agent: 1, time: ['18 分钟前', '18m'], ti: ['请求合并 PR #482：修复同步重试', 'Wants to merge PR #482: fix sync retry'], sn: ['38 行改动，全部测试通过，覆盖率 +0.4%。', '38 lines changed, all tests pass, coverage +0.4%.'], scope: ['1 个仓库', '1 repo'], cost: '¥ 0.12', rev: 1, rule: ['R-03 低风险合并', 'R-03 Low-risk merge'], ev: [['CI · 全部通过', 'CI · all green'], ['Diff 摘要', 'Diff summary']] },
    { id: 3, type: 'blocker', pri: 1, who: ['周远', 'Zhou Yuan'], time: ['1 小时前', '1h'], ti: ['“Atlas 定价页”被阻塞：等待法务确认条款', '“Atlas pricing page” blocked: waiting on legal terms'], sn: ['已超过 2 天，影响周四发布。', 'Over 2 days, affects the Thursday launch.'], body: ['定价页的退款条款需要法务确认。周远已两次催办，目前没有回复。建议你直接联系法务负责人，或指派给有权限的同事。', 'The refund clause on the pricing page needs legal sign-off. Zhou Yuan has nudged twice with no reply. Contact the legal lead directly or reassign to someone with authority.'] },
    { id: 4, type: 'mention', who: ['沈砚', 'Shen Yan'], time: ['1 小时前', '1h'], ti: ['@你：竞品摘要第 3 点需要补充数据来源', '@you: point 3 of the competitor summary needs a source'], sn: ['“Lumen 价格下调 18%”这一条没有引用。', 'The claim “Lumen cut prices by 18%” has no citation.'], body: ['“Lumen 价格下调 18%”这一条没有引用来源，评审前需要补上。可以让小析重新检索定价页并附上截图。', 'The claim “Lumen cut prices by 18%” has no citation. Add one before review; Xiaoxi can re-check the pricing page and attach a screenshot.'] },
    { id: 5, type: 'review', pri: 1, who: ['小析', 'Xiaoxi'], agent: 1, time: ['2 小时前', '2h'], ti: ['请审阅竞品摘要 v2（12 页）', 'Please review competitor summary v2 (12 pages)'], sn: ['新增 4 家竞品，所有结论均附来源。', 'Adds 4 competitors; every conclusion is cited.'], body: ['v2 相比 v1 新增 4 家竞品，重写了价格对比一节，并把每条结论链接到原始来源。耗时 14 分钟，成本 ¥1.80。', 'v2 adds 4 competitors, rewrites the pricing comparison and links every conclusion to its source. Took 14 minutes, cost ¥1.80.'], ev: [['来源 31 条', '31 sources'], ['检索 6 次', '6 searches']] },
    { id: 6, type: 'alert', pri: 1, who: ['预算', 'Budget'], time: ['3 小时前', '3h'], ti: ['研究助理本月预算已使用 90%', 'Research assistant has used 90% of its monthly budget'], sn: ['按当前速度，预计 18 日触达上限。', 'At the current pace it hits the cap on the 18th.'], body: ['小析本月已使用 ¥450 / ¥500。可以提高预算、限制检索深度，或保持不变，到达上限后它会暂停并通知你。', 'Xiaoxi has used ¥450 of ¥500. Raise the budget, limit search depth, or leave it; at the cap it pauses and notifies you.'] },
    { id: 7, type: 'mention', who: ['林悦', 'Lin Yue'], time: ['4 小时前', '4h'], ti: ['周会纪要已更新，请确认行动项', 'Weekly notes updated, please confirm action items'], sn: ['3 个行动项里有 1 个分配给了你。', '1 of the 3 action items is assigned to you.'], body: ['行动项：1）更新帮助中心（你）2）整理渠道合作条款（周远）3）预约法务评审（阿澜）。', 'Action items: 1) Update the help center (you) 2) Organise partner terms (Zhou Yuan) 3) Book legal review (Alan).'] },
    { id: 8, type: 'digest', who: ['小析', 'Xiaoxi'], agent: 1, time: ['6 小时前', '6h'], ti: ['昨日摘要 · 5 条新信号', 'Yesterday’s digest · 5 new signals'], sn: ['2 条与定价相关，1 条来自竞品发布。', '2 about pricing, 1 from a competitor launch.'], body: ['昨日信号：竞品 v3 发布、两篇行业文章、一条客户评论、一项监管更新。', 'Yesterday: a competitor v3 launch, two industry posts, a customer comment and a regulatory update.'] },
    { id: 9, type: 'approval', who: ['月影', 'Moon Shadow'], agent: 1, time: ['昨天', 'Yesterday'], ti: ['请求只读访问生产日志（24 小时）', 'Wants read-only access to production logs (24 h)'], sn: ['用于排查同步重试失败，访问到期自动收回。', 'To debug sync retry failures; access expires automatically.'], scope: ['生产日志', 'Production logs'], cost: '¥ 0.00', rev: 1, rule: ['R-21 临时访问', 'R-21 Temporary access'], ev: [['工单 #1182', 'Ticket #1182']] },
    { id: 10, type: 'review', who: ['周远', 'Zhou Yuan'], time: ['昨天', 'Yesterday'], ti: ['官网改版首页走查', 'Website redesign: homepage walkthrough'], sn: ['想在周三前确认首屏文案与插画。', 'Wants hero copy and art confirmed by Wednesday.'], body: ['首屏标题改为“让人和智能体一起把事做成”，插画使用新的月亮主题。', 'Hero title becomes “People and agents, getting it done together” with the new moon illustration.'] },
    { id: 11, type: 'alert', who: ['信号雷达', 'Signals radar'], time: ['昨天', 'Yesterday'], ti: ['竞品 Lumen 发布 v3，调整了定价', 'Competitor Lumen shipped v3 with new pricing'], sn: ['来源 RSS · 置信度 高', 'Source RSS · confidence high'], body: ['Lumen v3 的团队版从 $12 降到 $9，并加入了智能体席位。', 'Lumen v3 team plan drops from $12 to $9 and adds agent seats.'] },
    { id: 12, type: 'mention', who: ['阿澜', 'Alan'], agent: 1, time: ['周一', 'Mon'], ti: ['客户“星河教育”回复了续约邮件', 'Customer “Galaxy Edu” replied to the renewal email'], sn: ['希望把续约期限从 12 个月改为 24 个月。', 'They want to extend the term from 12 to 24 months.'], body: ['客户希望 24 个月并要求 8 折。我已起草回复，等你确认后发送。', 'They want 24 months and a 20% discount. I drafted a reply and will send it once you confirm.'] }
  ];
  var TYPE_ICON = { approval: 'shield-check', mention: 'at', blocker: 'alert-triangle', review: 'clipboard-check', alert: 'bell', digest: 'rss' };
  var TYPE_TONE = { approval: 'tag--warn', mention: 'tag--info', blocker: 'tag--bad', review: 'tag--info', alert: 'tag--warn', digest: '' };

  SC.css('inbox', [
    'button.row{border:0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);font:inherit}',
    '.ib{display:grid;grid-template-columns:minmax(300px,380px) 0 minmax(0,1fr);height:100%;min-height:0;background:var(--dsw-alias-bg-base)}',
    '.ib-list{display:flex;flex-direction:column;min-height:0;min-width:0}.ib-bar{padding:8px 16px 0;flex:none;display:flex;align-items:center;gap:8px}.ib-bar .tabs{flex:1;border-bottom:0;gap:16px}.ib-bar .tabs>button{font-size:var(--dsx-fs-dense)}.ib-bar .tabs .num{color:var(--dsw-alias-label-tertiary);font-size:var(--dsx-fs-meta);font-weight:400}.ib-bar .tabs>button[aria-selected="true"] .num{color:var(--dsw-alias-label-secondary)}',
    '.ib-scroll{flex:1;min-height:0;overflow:auto;outline:none;scrollbar-width:thin;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);margin-top:6px}.ib-scroll:focus-visible{box-shadow:inset 0 0 0 2px var(--dsw-alias-brand-accent)}',
    '.ib-row{position:relative;display:grid;grid-template-columns:16px 24px minmax(0,1fr) auto;gap:2px 10px;align-items:start;padding:10px 16px;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);cursor:pointer;transition:background .1s,opacity .16s,transform .16s var(--dsx-ease)}.ib-row:hover{background:var(--dsw-alias-interactive-bg-hover)}.ib-row[aria-selected="true"]{background:var(--dsw-specific-sidebar-nav-item-active)}.ib-row.is-leaving{opacity:0;transform:translateX(-12px)}',
    '.ib-lead{grid-row:1/3;width:16px;height:22px;display:grid;place-items:center;position:relative}.ib-lead .dot{display:none;background:var(--dsw-alias-brand-accent)}.ib-row.unread .ib-lead .dot{display:block}.ib-lead .check{position:absolute;inset:3px 0 auto 0;margin:auto;opacity:0;background:var(--dsw-alias-bg-base)}.ib-row:hover .ib-lead .check,.ib-row.is-picked .ib-lead .check{opacity:1}.ib-row:hover .ib-lead .dot,.ib-row.is-picked .ib-lead .dot{opacity:0}.ib-row.is-picked .ib-lead .check{background:var(--dsw-alias-brand-accent);box-shadow:none;color:#fff}.ib-lead .check .ic{width:12px;height:12px;color:currentColor;display:none}.ib-row.is-picked .ib-lead .check .ic{display:block}',
    '.ib-row .av{grid-row:1/3}.ib-row .ti{grid-column:3;grid-row:1;font-size:var(--dsx-fs-body);line-height:var(--dsx-lh-body);font-weight:var(--dsx-fw-regular);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ib-row.unread .ti{font-weight:var(--dsx-fw-semibold)}.ib-row .sn{grid-column:3;grid-row:2;font-size:var(--dsx-fs-meta);line-height:var(--dsx-lh-meta);color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ib-row .tm{grid-column:4;grid-row:1;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap;line-height:var(--dsx-lh-body)}.ib-row .tg{grid-column:4;grid-row:2;justify-self:end}',
    '.ib-keys{display:flex;gap:6px 14px;flex-wrap:wrap;padding:8px 16px;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);flex:none;align-items:center}.ib-keys span{display:inline-flex;gap:4px;align-items:center}.ib-keys .kbd{transition:background .1s,color .1s}.ib-keys .kbd.is-hit{background:var(--dsw-alias-brand-accent);color:#fff}',
    '.ib-bulk{display:flex;align-items:center;gap:8px;padding:6px 8px 6px 16px;background:var(--dsx-tonal);font-size:var(--dsx-fs-dense);flex:none}.ib-bulk .grow{flex:1}',
    '.ib-detail{display:flex;flex-direction:column;min-width:0;min-height:0}.ib-dh{display:flex;gap:8px;align-items:center;padding:8px 20px;flex:none;min-height:48px;box-sizing:border-box}.ib-db{flex:1;overflow:auto;padding:8px 28px 24px;scrollbar-width:thin}.ib-dc{max-width:640px;margin:0 auto;display:flex;flex-direction:column;gap:20px;animation:ib-in .16s var(--dsx-ease)}@keyframes ib-in{from{opacity:0;transform:translateY(4px)}}',
    '.ib-dc h1{margin:0;font-size:var(--dsx-fs-page);line-height:var(--dsx-lh-page);font-weight:var(--dsx-fw-semibold)}.ib-dc .body{margin:0;font-size:var(--dsx-fs-body);line-height:1.7;max-width:68ch}.ib-dc .from{display:flex;gap:10px;align-items:center}',
    '.ib-act{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:10px 20px;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);flex:none}.ib-act .btn .kbd{margin-left:2px}.ib-act .btn--primary .kbd{background:rgba(255,255,255,.16);color:inherit}.ib-act .grow{flex:1}',
    '.ib-reply{display:flex;gap:8px;align-items:center}',
    '.ib-help{position:absolute;right:16px;top:52px;z-index:30;width:280px;padding:12px;border-radius:var(--dsw-radius-lg)}.ib-help .r{display:flex;align-items:center;gap:6px;height:28px;font-size:var(--dsx-fs-dense)}.ib-help .r span:first-child{flex:1;color:var(--dsw-alias-label-secondary)}',
    '.ib-back{display:none}.ib-wrap{position:relative;height:100%;min-height:0}',
    '.ib.is-narrow{grid-template-columns:minmax(0,1fr)}.ib.is-narrow .vr,.ib.is-narrow .ib-detail{display:none}.ib.is-narrow.show-detail .ib-list{display:none}.ib.is-narrow.show-detail .ib-detail{display:flex}.ib.is-narrow .ib-back{display:inline-grid}.ib.is-narrow .ib-keys{display:none}.ib.is-narrow .ib-db{padding:8px 16px 20px}.ib.is-narrow .ib-act{padding:10px 12px}.ib.is-narrow .ib-row{min-height:64px}.ib.is-narrow .ib-act .btn{height:44px}.ib.is-narrow .iconbtn{width:44px;height:44px}'
  ].join(''));

  SC.register({
    id: 'inbox', group: 'daily', icon: 'inbox', title: { zh: '收件箱分诊', en: 'Inbox triage' }, desc: { zh: '键盘分诊：J/K 移动，A 批准，R 拒绝或回复，E 完成，H 推迟，X 选择，Z 撤销', en: 'Keyboard triage: J/K move, A approve, R reject or reply, E done, H snooze, X select, Z undo' }, keywords: 'inbox approvals triage keyboard',
    render: function (el) {
      var lang = SC.state.lang, L2 = function (a) { return a[lang === 'zh' ? 0 : 1]; };
      var items = D.map(function (x) { return Object.assign({}, x, { st: 'new', res: '', unread: x.id <= 6 }); });
      var tab = 'P', cur = items[0].id, picked = {}, undo = [], detailOpen = false, helpOpen = false, narrow = false;
      var content;
      function inTab(x) { return tab === 'A' ? x.st === 'new' : tab === 'P' ? x.st === 'new' && x.pri : tab === 'S' ? x.st === 'snoozed' : x.st === 'done'; }
      function list() { return items.filter(inTab); }
      function counts() { return { P: items.filter(function (x) { return x.st === 'new' && x.pri; }).length, A: items.filter(function (x) { return x.st === 'new'; }).length, S: items.filter(function (x) { return x.st === 'snoozed'; }).length, D: items.filter(function (x) { return x.st === 'done'; }).length }; }
      function byId(id) { return items.filter(function (x) { return x.id === id; })[0]; }

      function rowHTML(x) {
        return '<div class="ib-row' + (x.unread ? ' unread' : '') + (picked[x.id] ? ' is-picked' : '') + '" role="option" id="ib-r' + x.id + '" data-id="' + x.id + '" aria-selected="' + (x.id === cur) + '"><span class="ib-lead"><i class="dot"></i><span class="check" data-pick aria-hidden="true">' + I('check') + '</span></span>' +
          '<span class="av">' + U.avatar(L2(x.who), { size: 'sm', agent: x.agent }) + '</span><div class="ti">' + esc(L2(x.ti)) + '</div><div class="sn">' + (x.st !== 'new' ? esc(x.res) + ' · ' : '<span>' + esc(L2(x.who)) + '</span> · ') + esc(L2(x.sn)) + '</div><span class="tm">' + esc(L2(x.time)) + '</span><span class="tg tag ' + (TYPE_TONE[x.type] || '') + '">' + esc(S('t_' + x.type)) + '</span></div>';
      }
      function emptyHTML() {
        var t = tab === 'S' ? 'emptyS' : tab === 'D' ? 'emptyDn' : 'empty';
        return '<div class="empty" style="padding-top:64px">' + I(tab === 'P' || tab === 'A' ? 'check-circle' : 'archive', 20, 'ic--lg') + '<div class="t-title">' + esc(S(t)) + '</div>' + (tab === 'P' || tab === 'A' ? '<div style="max-width:36ch">' + esc(S('emptyD')) + '</div>' : '') + '</div>';
      }
      function detailHTML() {
        var x = byId(cur), vis = list();
        if (!x || (!vis.length)) return '<div class="empty" style="margin:auto;padding-top:120px">' + I('inbox', 20, 'ic--lg') + '<div class="t-title">' + esc(S('pick')) + '</div><div>' + esc(S('pickD')) + '</div></div>';
        var pend = x.st === 'new';
        var h = '<div class="ib-dh"><button class="iconbtn ib-back" type="button" data-back aria-label="' + esc(S('back')) + '">' + I('arrow-left') + '</button><span class="tag ' + (TYPE_TONE[x.type] || '') + '">' + esc(S('t_' + x.type)) + '</span>' + (x.pri ? '<span class="tag tag--bad"><i class="dot dot--bad" style="width:6px;height:6px"></i>' + esc(S('priority')) + '</span>' : '') + '<span class="grow"></span><button class="iconbtn" type="button" data-nav="-1" aria-label="prev" title="K">' + I('chevron-up') + '</button><button class="iconbtn" type="button" data-nav="1" aria-label="next" title="J">' + I('chevron-down') + '</button></div>';
        h += '<div class="ib-db"><div class="ib-dc" key="' + x.id + '"><div class="from">' + U.avatar(L2(x.who), { size: 'lg', agent: x.agent }) + '<div><div style="font-weight:500">' + esc(L2(x.who)) + '</div><div class="t-meta">' + esc(L2(x.time)) + (x.agent ? ' · ' + SC.L('智能体', 'agent') : '') + '</div></div></div><h1>' + esc(L2(x.ti)) + '</h1>';
        if (!pend) h += '<div class="notice ' + (x.st === 'done' ? 'notice--ok' : '') + '">' + I(x.st === 'done' ? 'check-circle' : 'snooze') + '<div class="grow"><b style="font-weight:500">' + esc(x.res) + '</b></div><button class="btn btn--ghost btn--sm" type="button" data-undo-one="' + x.id + '">' + I('undo', 14) + esc(S('undo')) + '</button></div>';
        if (x.type === 'approval') {
          h += '<p class="body c-2">' + esc(L2(x.sn)) + '</p><dl class="kv"><dt>' + esc(S('scope')) + '</dt><dd>' + esc(L2(x.scope)) + '</dd><dt>' + esc(S('cost')) + '</dt><dd class="num">' + x.cost + '</dd><dt>' + esc(S('rev')) + '</dt><dd>' + esc(S(x.rev ? 'yes' : 'no')) + '</dd><dt>' + esc(S('rule')) + '</dt><dd>' + esc(L2(x.rule)) + '</dd></dl>';
        } else h += '<p class="body">' + esc(L2(x.body)) + '</p>';
        if (x.ev) h += '<div><div class="sec-head" style="padding-top:0"><span class="t-title">' + esc(S('evidence')) + '</span></div><div class="rows">' + x.ev.map(function (e) { return '<button class="row" type="button" style="min-height:36px">' + I('link') + '<span class="row__main"><span class="row__title" style="font-weight:400">' + esc(L2(e)) + '</span></span></button>'; }).join('') + '</div></div>';
        h += '<div><div class="sec-head" style="padding-top:0"><span class="t-title">' + esc(S('timeline')) + '</span></div><div class="rows"><div class="row" style="align-items:flex-start">' + I(TYPE_ICON[x.type]) + '<span class="row__main"><span class="row__title" style="font-weight:400">' + esc(L2(x.who)) + ' <span class="c-3 num" style="font-size:var(--dsx-fs-meta)">' + esc(L2(x.time)) + '</span></span><span class="row__sub" style="white-space:normal">' + esc(L2(x.sn)) + '</span></span></div></div></div>';
        h += '<div class="ib-reply"><input class="input" placeholder="' + esc(S('reply')) + '" aria-label="' + esc(S('reply')) + '"><button class="btn btn--outline" type="button">' + esc(S('send')) + '</button></div></div></div>';
        if (pend) h += '<div class="ib-act"><button class="btn btn--primary" type="button" data-do="a">' + I('check', 14) + esc(S('a_' + x.type)) + U.kbd('A') + '</button><button class="btn btn--outline" type="button" data-do="r">' + esc(S('r_' + x.type)) + U.kbd('R') + '</button><span class="grow"></span><button class="btn btn--ghost" type="button" data-do="h" aria-label="' + esc(S('snooze')) + '" title="' + esc(S('snooze')) + '">' + I('snooze', 14) + U.kbd('H') + '</button><button class="btn btn--ghost" type="button" data-do="e" aria-label="' + esc(S('done')) + '" title="' + esc(S('done')) + '">' + I('archive', 14) + U.kbd('E') + '</button></div>';
        return h;
      }
      function bulkHTML() {
        var n = Object.keys(picked).filter(function (k) { return picked[k]; }).length; if (!n) return '';
        return '<div class="ib-bulk"><b style="font-weight:500">' + esc(S('sel', { n: n })) + '</b><span class="grow"></span><button class="btn btn--ghost btn--sm" type="button" data-bulk="e">' + I('check', 14) + esc(S('bulkDone')) + '</button><button class="btn btn--ghost btn--sm" type="button" data-bulk="h">' + I('snooze', 14) + esc(S('bulkSnooze')) + '</button><button class="iconbtn" type="button" data-bulk="c" aria-label="' + esc(S('clear')) + '">' + I('x', 14) + '</button></div>';
      }
      function keysHTML() { return [['J K', 'hMove'], ['A', 'hA'], ['R', 'hR'], ['E', 'hE'], ['H', 'hH'], ['X', 'hX'], ['Z', 'hZ']].map(function (k) { return '<span>' + k[0].split(' ').map(function (c) { return '<kbd class="kbd" data-k="' + c.toLowerCase() + '">' + c + '</kbd>'; }).join('') + esc(S(k[1])) + '</span>'; }).join(''); }
      function helpHTML() { return '<div class="menu ib-help" role="dialog" aria-label="' + esc(S('help')) + '"><b style="font-size:var(--dsx-fs-dense);font-weight:500">' + esc(S('help')) + '</b><div style="margin-top:6px">' + [['J K', 'hMove'], ['A', 'hA'], ['R', 'hR'], ['E', 'hE'], ['H', 'hH'], ['X', 'hX'], ['⌘ A', 'hSel'], ['Z', 'hZ']].map(function (k) { return '<div class="r"><span>' + esc(S(k[1])) + '</span>' + k[0].split(' ').map(function (c) { return U.kbd(c); }).join('') + '</div>'; }).join('') + '</div></div>'; }

      function render() {
        var c = counts(), vis = list(); if (vis.length && !vis.some(function (x) { return x.id === cur; })) cur = vis[0].id; if (!vis.length) cur = null;
        var tabs = [['P', 'tabP'], ['A', 'tabA'], ['S', 'tabS'], ['D', 'tabD']];
        content.innerHTML = '<div class="ib-wrap"><div class="ib' + (narrow ? ' is-narrow' : '') + (detailOpen ? ' show-detail' : '') + '" id="ib"><section class="ib-list"><div class="ib-bar"><div class="tabs" role="tablist" id="ib-tabs">' + tabs.map(function (t) { return '<button role="tab" type="button" data-tab="' + t[0] + '" aria-selected="' + (tab === t[0]) + '">' + esc(S(t[1])) + ' <span class="num">' + c[t[0]] + '</span></button>'; }).join('') + '</div><button class="iconbtn" type="button" data-help aria-label="' + esc(S('help')) + '" title="?">' + I('keyboard') + '</button></div>' + bulkHTML() +
          '<div class="ib-scroll" id="ib-scroll" role="listbox" aria-label="' + esc(S('title')) + '" aria-activedescendant="' + (cur ? 'ib-r' + cur : '') + '" tabindex="0">' + (vis.length ? vis.map(rowHTML).join('') : emptyHTML()) + '</div><div class="ib-keys">' + keysHTML() + '</div></section><span class="vr"></span><section class="ib-detail" id="ib-detail" aria-live="polite">' + detailHTML() + '</section></div>' + (helpOpen ? helpHTML() : '') + '</div>';
        var cur$ = cur && $('#ib-r' + cur, content); if (cur$) cur$.scrollIntoView({ block: 'nearest' });
      }
      function flash(k) { var e = $('.ib-keys [data-k="' + k + '"]', content); if (e) { e.classList.add('is-hit'); setTimeout(function () { e.classList.remove('is-hit'); }, 160); } }
      function move(d) { var v = list(); if (!v.length) return; var i = v.findIndex(function (x) { return x.id === cur; }); i = Math.max(0, Math.min(v.length - 1, i + d)); cur = v[i].id; var x = byId(cur); x.unread = false; $$('.ib-row', content).forEach(function (r) { r.setAttribute('aria-selected', +r.dataset.id === cur); r.classList.remove('unread'); }); var sc = $('#ib-scroll', content); sc.setAttribute('aria-activedescendant', 'ib-r' + cur); var r = $('#ib-r' + cur, content); if (r) r.scrollIntoView({ block: 'nearest' }); $('#ib-detail', content).innerHTML = detailHTML(); }
      function apply(ids, kind) {
        var v = list(), idx = v.findIndex(function (x) { return x.id === cur; });
        var snap = ids.map(function (id) { var x = byId(id); return { id: id, st: x.st, res: x.res }; });
        ids.forEach(function (id) { var x = byId(id); x.unread = false; if (kind === 'a') { x.st = 'done'; x.res = S('res_' + x.type); } else if (kind === 'r') { x.st = 'done'; x.res = S('rr_' + x.type); } else if (kind === 'e') { x.st = 'done'; x.res = S('res_done'); } else if (kind === 'h') { x.st = 'snoozed'; x.res = S('res_snooze'); } delete picked[id]; });
        undo.push(snap);
        var after = list(); var nxt = after[Math.min(idx, after.length - 1)]; cur = nxt ? nxt.id : null;
        var rows = ids.map(function (id) { return $('#ib-r' + id, content); }); rows.forEach(function (r) { if (r) r.classList.add('is-leaving'); });
        setTimeout(function () { render(); }, 160);
        var x0 = byId(ids[0]);
        SC.toast({ title: ids.length > 1 ? S(kind === 'h' ? 'bulkSnooze' : 'bulkDone') + ' · ' + ids.length : x0.res, desc: ids.length > 1 ? '' : L2(x0.ti), tone: kind === 'r' ? 'info' : kind === 'h' ? 'accent' : 'success', action: { label: S('undo') + ' Z', onClick: doUndo }, duration: 6000 });
      }
      function doUndo() { var s = undo.pop(); if (!s) return; s.forEach(function (o) { var x = byId(o.id); x.st = o.st; x.res = o.res; }); cur = s[0].id; if (!inTab(byId(cur))) { tab = byId(cur).st === 'snoozed' ? 'S' : byId(cur).pri ? 'P' : 'A'; } render(); }
      function act(kind) {
        flash(kind);
        var ids = Object.keys(picked).filter(function (k) { return picked[k]; }).map(Number);
        if (!ids.length && cur) ids = [cur]; if (!ids.length) return;
        var x = byId(ids[0]); if (x.st !== 'new' && tab !== 'A') return;
        if (kind === 'r' && x.type === 'mention' && ids.length === 1) { var inp = $('.ib-detail .input', content); if (inp) { inp.focus(); flash('r'); return; } }
        apply(ids.filter(function (id) { return byId(id).st === 'new'; }), kind);
      }

      content = SC.mountShell(el, { active: 'inbox', title: S('title'), actions: '<button class="iconbtn" type="button" aria-label="' + esc(S('filter')) + '" title="' + esc(S('filter')) + '">' + I('filter') + '</button>' });
      content.style.overflow = 'hidden';
      function fit() { var n = content.getBoundingClientRect().width < 760; if (n !== narrow) { narrow = n; render(); } }
      narrow = content.getBoundingClientRect().width < 760; render();
      var ro = new ResizeObserver(fit); ro.observe(content);
      el.addEventListener('click', function (e) {
        var t = e.target.closest('button,.ib-row'); if (!t) return;
        if (t.dataset.tab) { tab = t.dataset.tab; picked = {}; render(); return; }
        if (t.classList.contains('ib-row')) { var id = +t.dataset.id; if (e.target.closest('[data-pick]')) { picked[id] = !picked[id]; render(); return; } cur = id; byId(id).unread = false; detailOpen = true; render(); return; }
        if (t.hasAttribute('data-back')) { detailOpen = false; render(); return; }
        if (t.dataset.nav) { move(+t.dataset.nav); return; }
        if (t.dataset.do) { act(t.dataset.do); return; }
        if (t.hasAttribute('data-help')) { helpOpen = !helpOpen; render(); return; }
        if (t.dataset.bulk) { if (t.dataset.bulk === 'c') { picked = {}; render(); } else act(t.dataset.bulk); return; }
        if (t.dataset.undoOne) { doUndo(); }
      });
      function onKey(e) {
        var tg = e.target; if (tg && (/^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName) || tg.isContentEditable)) return;
        if (document.querySelector('.cl-dialog,.cl-cmdk,.dsx-dialog,.dsx-cmdk,.menu[data-palette]')) return;
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); list().forEach(function (x) { picked[x.id] = true; }); render(); return; }
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        var k = e.key;
        if (k === 'j' || k === 'ArrowDown') { e.preventDefault(); flash('j'); move(1); } else if (k === 'k' || k === 'ArrowUp') { e.preventDefault(); flash('k'); move(-1); }
        else if (k === 'a') { act('a'); } else if (k === 'r') { e.preventDefault(); act('r'); } else if (k === 'e') { act('e'); } else if (k === 'h') { act('h'); }
        else if (k === 'x') { if (cur) { picked[cur] = !picked[cur]; flash('x'); render(); } } else if (k === 'z') { flash('z'); doUndo(); }
        else if (k === '?') { helpOpen = !helpOpen; render(); } else if (k === 'Escape') { if (helpOpen) { helpOpen = false; render(); } else if (Object.keys(picked).length) { picked = {}; render(); } else if (detailOpen) { detailOpen = false; render(); } }
      }
      document.addEventListener('keydown', onKey);
      return function () { document.removeEventListener('keydown', onKey); ro.disconnect(); };
    }
  });
})();
