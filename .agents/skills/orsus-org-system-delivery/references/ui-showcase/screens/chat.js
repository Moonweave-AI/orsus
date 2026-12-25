/* Chat: channels + threads with agents. Streaming replies, collapsed tool-call groups, inline approval intent preview, @mention picker, presence.
   Keyboard: Enter sends, Shift+Enter newline, Esc stops a stream or closes the picker, Y / N on a focused approval card. All state is live. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$;
  var S = SC.strings('chm', {
    zh: {
      title: '对话', channels: '频道', agents: '智能体', people: '同事', demo: '演示状态', sNormal: '正常', sLoad: '加载中', sEmpty: '空频道', sErr: '出错', replay: '重播流式回复',
      topic: '产品组 · Atlas 发布与客户续约', members: '成员', ctx: '本线程', ctxCost: '今日成本', ctxRuns: '智能体运行', ctxPending: '待你批准', pinned: '置顶', pin1: 'Atlas 发布清单', pin2: '续约合同模板 v3',
      today: '今天', agentTag: '智能体', toolsUsed: '使用了 {n} 个工具', secs: '{s} 秒', thinking: '正在思考…', stop: '停止', stopped: '已停止生成', send: '发送', composerPh: '给 #产品 发消息，用 @ 提及同事或智能体', composerPhAgent: '给 {a} 发消息', mention: '提及', pickerLabel: '提及候选', noMatch: '没有匹配的成员',
      attach: '添加附件', mode: '模式', mAsk: '询问', mAct: '执行', mPlan: '计划', modeAsk: '只回答，不动手', modePlan: '先给计划，等你确认', modeAct: '按自主度直接执行', budget: '线程预算', enterHint: '回车发送，Shift + 回车换行，Esc 停止生成',
      aprWhat: '请求发送续约合同给 3 位客户', aprWhy: '触发规则“续约率低于 90%”，由 阿澜 在 L2 授权内发起', scope: '范围', scopeV: '3 位客户 · 3 封邮件', cost: '成本', rev: '可撤回', revV: '发送后 15 分钟内可召回', plan: '执行计划', st1: '填充合同模板，生成 3 份草稿', st2: '用公司邮箱发送给客户联系人', st3: '在 CRM 记录并创建跟进任务',
      approve: '批准', edit: '编辑', reject: '拒绝', ask: '提问', approved: '已批准', rejected: '已拒绝', undoWin: '可在 {m} 分钟内撤销', undo: '撤销', undone: '已撤销，邮件未发送', intent: '待你批准', shortcuts: 'Y 批准 · N 拒绝',
      u1: '@阿澜 帮我看一下续约率低于 90% 的客户，准备好续约合同，发之前先给我确认。', a1: '找到 3 位符合条件的客户：星河教育、澜山咨询、云杉设计。合同草稿已用 v3 模板生成，并避开了周三法务评审。发送前需要你确认：',
      a1done: '已发送 3 封邮件，并在 CRM 里创建了跟进任务。15 分钟内可以召回。', n1t: 'PR #482 的 38 行改动已通过全部测试，覆盖率 +0.4%。等你批准后合并。', u2: '@小析 Lumen 发了 v3，价格动了吗？帮我对比一下。', x1t: '正在整理对比', x1r: '读取 5 个来源',
      st: 'Lumen v3 把入门档从 ¥99 调到 ¥129，并新增按席位计费；我们的优势集中在 API 稳定性和审计日志 [1][2]。完整对比表已放进共享文档，需要我把结论同步到 Atlas 定价页草稿吗？',
      src1: 'Lumen 定价页 · 11 月 15 日', src2: '客户访谈纪要 · 星河教育', reply1: '收到，我会按这个范围处理。', reply2: '好的，已记下。需要时随时叫我。', reply3: '明白了。我先列出计划，确认后再执行。',
      emptyT: '#运营 还没有消息', emptyD: '发第一条消息，或用 @ 把智能体拉进来。新频道里的智能体默认自主度为 L1（只提议）。', emptyBtn: '提及 小析', toolErr: '工具调用失败', toolErrD: 'competitors.fetch · 对方站点返回 503，已重试 2 次。部分结果未写入。', retry: '重试', budgetT: '线程预算已用完', budgetD: '本线程 ¥5.00 已用尽，小析 已暂停。提高预算后继续。', raise: '提高到 ¥10', raised: '线程预算已提高到 ¥10',
      offline: '夜巡 已暂停', offlineD: '最后一次心跳 14 分钟前，提及它的消息会排队。', back: '返回频道', live: '{a} 回复完成', lvl: 'L{n}', lvl1: '只提议', lvl2: '批准后执行', lvl3: '范围内自主', online: '在线', running: '运行中', paused: '已暂停', offl: '离线', srcPrev: '来源预览', draftOpen: '已把草稿打开到右侧（演示）', retried: '已重试，抓取成功', now: '刚刚',
      c1: '综合', c2: '产品', c3: '值班', c4: '运营', a_xi: '小析', a_al: '阿澜', a_nw: '夜巡', p_zy: '周远', p_sy: '沈砚', roleXi: '研究助理', roleAl: '运营助理', roleNw: '代码审阅', roleZy: '产品经理', roleSy: '设计', roleMe: '运营负责人', me: '林知夏'
    },
    en: {
      title: 'Chat', channels: 'Channels', agents: 'Agents', people: 'People', demo: 'Demo state', sNormal: 'Normal', sLoad: 'Loading', sEmpty: 'Empty channel', sErr: 'Error', replay: 'Replay stream',
      topic: 'Product team · Atlas launch and customer renewals', members: 'Members', ctx: 'This thread', ctxCost: 'Cost today', ctxRuns: 'Agent runs', ctxPending: 'Waiting on you', pinned: 'Pinned', pin1: 'Atlas launch checklist', pin2: 'Renewal contract template v3',
      today: 'Today', agentTag: 'Agent', toolsUsed: 'Used {n} tools', secs: '{s}s', thinking: 'Thinking…', stop: 'Stop', stopped: 'Generation stopped', send: 'Send', composerPh: 'Message #product, use @ to mention people or agents', composerPhAgent: 'Message {a}', mention: 'Mention', pickerLabel: 'Mention suggestions', noMatch: 'No matching members',
      attach: 'Add attachment', mode: 'Mode', mAsk: 'Ask', mAct: 'Act', mPlan: 'Plan', modeAsk: 'Answer only, take no action', modePlan: 'Propose a plan and wait for you', modeAct: 'Act within its autonomy level', budget: 'Thread budget', enterHint: 'Enter to send, Shift + Enter for a new line, Esc to stop',
      aprWhat: 'Wants to send the renewal contract to 3 customers', aprWhy: 'Triggered by the rule “renewal rate below 90%”, started by Alan under L2 authority', scope: 'Scope', scopeV: '3 customers · 3 emails', cost: 'Cost', rev: 'Reversible', revV: 'Recallable for 15 min after sending', plan: 'Plan', st1: 'Fill the contract template, create 3 drafts', st2: 'Send from the company mailbox to customer contacts', st3: 'Log in CRM and create follow-up tasks',
      approve: 'Approve', edit: 'Edit', reject: 'Reject', ask: 'Ask', approved: 'Approved', rejected: 'Rejected', undoWin: 'Undo for {m} min', undo: 'Undo', undone: 'Undone, nothing was sent', intent: 'Needs your approval', shortcuts: 'Y approve · N reject',
      u1: '@Alan please look at customers with renewal rate under 90% and prepare renewal contracts. Check with me before sending.', a1: 'Found 3 matching customers: Galaxy Edu, Lanshan Consulting, Yunshan Design. Drafts use template v3 and avoid Wednesday’s legal review. I need your confirmation before sending:',
      a1done: 'Sent 3 emails and created follow-up tasks in CRM. You can recall them for 15 minutes.', n1t: 'The 38-line change in PR #482 passes every test, coverage +0.4%. Waiting for your approval to merge.', u2: '@Xiaoxi Lumen shipped v3. Did the pricing move? Please compare.', x1t: 'Organising the comparison', x1r: 'Read 5 sources',
      st: 'Lumen v3 moves the entry tier from ¥99 to ¥129 and adds per-seat billing; our edge is API stability and audit logs [1][2]. The full comparison is in the shared doc. Want me to sync the conclusion into the Atlas pricing draft?',
      src1: 'Lumen pricing page · Nov 15', src2: 'Interview notes · Galaxy Edu', reply1: 'Got it, I will work within that scope.', reply2: 'Noted. Call me whenever you need.', reply3: 'Understood. I will list a plan first and run it after you confirm.',
      emptyT: 'No messages in #ops yet', emptyD: 'Send the first message, or @ an agent to bring it in. Agents in a new channel start at L1 (propose only).', emptyBtn: 'Mention Xiaoxi', toolErr: 'Tool call failed', toolErrD: 'competitors.fetch · the site returned 503 after 2 retries. Some results were not written.', retry: 'Retry', budgetT: 'Thread budget used up', budgetD: 'This thread’s ¥5.00 is spent and Xiaoxi is paused. Raise the budget to continue.', raise: 'Raise to ¥10', raised: 'Thread budget raised to ¥10',
      offline: 'Night Watch is paused', offlineD: 'Last heartbeat 14 minutes ago; messages mentioning it will queue.', back: 'Back to channels', live: '{a} finished replying', lvl: 'L{n}', lvl1: 'Propose only', lvl2: 'Act after approval', lvl3: 'Autonomous in scope', online: 'Online', running: 'Running', paused: 'Paused', offl: 'Offline', srcPrev: 'Source preview', draftOpen: 'Opened the draft in the side panel (demo)', retried: 'Retried, fetch succeeded', now: 'now',
      c1: 'general', c2: 'product', c3: 'on-call', c4: 'ops', a_xi: 'Xiaoxi', a_al: 'Alan', a_nw: 'Night Watch', p_zy: 'Zhou Yuan', p_sy: 'Shen Yan', roleXi: 'Research', roleAl: 'Operations', roleNw: 'Code review', roleZy: 'Product manager', roleSy: 'Design', roleMe: 'Head of Operations', me: 'Lin Zhixia'
    }
  });
  SC.css('chat', [
    '.chm{display:grid;grid-template-columns:208px 0 minmax(0,1fr) 0 248px;height:100%;min-height:0;background:var(--dsw-alias-bg-base)}',
    '.chm-list{overflow:auto;padding:12px 8px;display:flex;flex-direction:column;gap:12px;scrollbar-width:thin;min-height:0}.chm-list h2{margin:0 8px 4px;font-size:var(--dsx-fs-meta);line-height:var(--dsx-lh-meta);font-weight:var(--dsx-fw-medium);color:var(--dsw-alias-label-tertiary)}',
    '.chm-li{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;height:var(--dsx-row-h);padding:0 8px;border-radius:var(--dsw-radius-md);font-size:var(--dsx-fs-body);color:var(--dsw-alias-label-secondary);cursor:pointer}.chm-li:hover{background:var(--dsw-specific-sidebar-nav-item-hover)}.chm-li:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:-2px}.chm-li[aria-current="true"]{background:var(--dsw-specific-sidebar-nav-item-active);color:var(--dsw-alias-label-primary);font-weight:var(--dsx-fw-medium)}.chm-li.is-unread{color:var(--dsw-alias-label-primary);font-weight:var(--dsx-fw-semibold)}.chm-li span.n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.chm-main{display:flex;flex-direction:column;min-width:0;min-height:0;position:relative}.chm-demo{display:flex;align-items:center;gap:8px;padding:6px 20px;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);flex:none;overflow:auto;scrollbar-width:none}.chm.is-narrow .tl-h{min-height:44px}.chm.is-narrow .pill{min-height:44px;padding:0 12px}.chm.is-narrow .chm-cite{position:relative}.chm.is-narrow .chm-cite::after{content:\"\";position:absolute;inset:-14px -8px}.chm.is-narrow .chm-demo{padding:6px 16px}.chm.is-narrow .chm-demo>span,.chm.is-narrow .chm-demo .btn span{display:none}.chm.is-narrow .chm-demo>.btn{margin-left:auto;width:44px;padding:0}.chm.is-narrow .chm-demo .seg{max-width:calc(100% - 52px);overflow:auto;scrollbar-width:none}.chm.is-narrow .chm-demo .seg>button{white-space:nowrap;flex:none;padding:0 10px}.chm-demo>span{white-space:nowrap}.chm-demo .seg{flex:none}.chm-demo .btn{margin-left:auto;flex:none}',
    '.chm-head{display:flex;align-items:center;gap:10px;padding:8px 20px 12px;flex:none;min-height:48px}.chm-head h1{margin:0;font-size:var(--dsx-fs-title);line-height:var(--dsx-lh-title);font-weight:var(--dsx-fw-semibold);display:flex;align-items:center;gap:8px}.chm-head .tp{font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.chm-head .grow{flex:1;min-width:0;display:grid;gap:1px}.chm-back{display:none}',
    '.chm-scroll{flex:1;min-height:0;overflow:auto;padding:8px 20px;scrollbar-width:thin;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.chm-col{max-width:720px;margin:0 auto;display:flex;flex-direction:column;gap:20px;padding:12px 0}.chm-day{display:flex;justify-content:center;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary)}',
    '.chm-msg{display:grid;grid-template-columns:28px minmax(0,1fr);gap:0 12px}.chm-msg .hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-height:24px}.chm-msg .hd b{font-size:var(--dsx-fs-body);font-weight:var(--dsx-fw-semibold)}.chm-msg .hd time{font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}.chm-msg .bd{min-width:0;display:flex;flex-direction:column;gap:10px;font-size:var(--dsx-fs-body);line-height:1.65}.chm-msg .bd p{margin:0;overflow-wrap:anywhere}.chm-mn{color:var(--dsw-alias-link);font-weight:var(--dsx-fw-medium)}',
    '.chm-me{display:flex;flex-direction:column;align-items:flex-end;gap:2px}.chm-me .blk{max-width:min(80%,520px);padding:8px 14px;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-bubble);font-size:var(--dsx-fs-body);line-height:1.6;overflow-wrap:anywhere}.chm-me time{font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}',
    '.chm-tools .tl-h{all:unset;box-sizing:border-box;cursor:pointer;display:flex;align-items:center;gap:8px;width:100%;min-height:28px;font-size:var(--dsx-fs-dense);color:var(--dsw-alias-label-tertiary);border-radius:var(--dsw-radius-sm)}.chm-tools .tl-h:hover{color:var(--dsw-alias-label-secondary)}.chm-tools .tl-h:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}.chm-tools .sum{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.chm-tools .sum b{font-weight:var(--dsx-fw-medium);color:var(--dsw-alias-label-secondary)}.chm-tools .chev{transition:transform .15s var(--dsx-ease)}.chm-tools.is-open .chev{transform:rotate(180deg)}',
    '.chm-tl{display:none;margin:4px 0 0 7px;padding-left:14px;border-left:var(--dsx-hairline) solid var(--dsw-alias-border-l3)}.chm-tools.is-open .chm-tl{display:flex;flex-direction:column;gap:10px}.chm-t{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:2px 8px;font-size:var(--dsx-fs-meta);line-height:var(--dsx-lh-meta)}.chm-t .ic{width:14px;height:14px;margin-top:2px;color:var(--dsw-alias-state-success-primary)}.chm-t.is-fail .ic{color:var(--dsw-alias-state-error-primary)}.chm-t code{font-family:var(--ds-font-family-code);font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-primary)}.chm-t .ms{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}.chm-t .ar,.chm-t .rs{grid-column:2/4;font-family:var(--ds-font-family-code);color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}.chm-t .rs{color:var(--dsw-alias-label-secondary);font-family:inherit}',
    '.chm-run{display:flex;align-items:center;gap:8px;font-size:var(--dsx-fs-dense);color:var(--dsw-alias-label-secondary)}.chm-run .dot{background:var(--dsw-alias-brand-accent);animation:chm-pulse 1.2s ease-in-out infinite}@keyframes chm-pulse{50%{opacity:.25}}.chm-cursor::after{content:"";display:inline-block;width:6px;height:1.05em;margin-left:2px;vertical-align:-2px;border-radius:2px;background:var(--dsw-alias-brand-accent);animation:chm-blink 1s steps(2) infinite}@keyframes chm-blink{50%{opacity:0}}@media (prefers-reduced-motion:reduce){.chm-cursor::after,.chm-run .dot{animation:none}}',
    '.chm-cite{all:unset;box-sizing:border-box;display:inline-grid;place-items:center;min-width:16px;height:16px;padding:0 4px;margin:0 1px;border-radius:8px;background:var(--dsx-tonal);font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-secondary);cursor:pointer;vertical-align:1px}.chm-cite:hover{color:var(--dsw-alias-link)}.chm-cite:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:1px}.chm-src{display:flex;gap:4px 14px;flex-wrap:wrap}.chm-src span{font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);display:inline-flex;gap:5px;align-items:center}.chm-src .ic{width:12px;height:12px}',
    '.chm-ap{scroll-margin:80px;display:flex;flex-direction:column;gap:12px}.chm-ap:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}.chm-ap .top{display:flex;align-items:flex-start;gap:10px}.chm-ap .top b{font-weight:var(--dsx-fw-medium);line-height:1.4}.chm-ap .top small{display:block;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);margin-top:2px;line-height:1.5}.chm-ap ol{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px;counter-reset:s}.chm-ap li{display:flex;gap:8px;align-items:flex-start;font-size:var(--dsx-fs-dense);line-height:var(--dsx-lh-dense);color:var(--dsw-alias-label-secondary)}.chm-ap li i{counter-increment:s;flex:none;width:16px;text-align:right;font-style:normal;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}.chm-ap li i::before{content:counter(s) "."}.chm-ap li.is-done{color:var(--dsw-alias-label-tertiary);text-decoration:line-through}.chm-ap .acts{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.chm-ap .acts .ks{margin-left:auto;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary)}',
    '.chm-ap .dec{display:flex;align-items:center;gap:10px;font-size:var(--dsx-fs-dense);flex-wrap:wrap}.chm-ap .dec .tm{color:var(--dsw-alias-label-tertiary);font-size:var(--dsx-fs-meta);font-variant-numeric:tabular-nums}',
    '.chm-comp{padding:8px 20px 16px;flex:none;position:relative}.chm-box{max-width:720px;margin:0 auto;border-radius:var(--dsw-radius-xl);background:var(--dsw-specific-input-major);box-shadow:var(--dsw-elevation-panel);transition:box-shadow .15s}.chm-box:focus-within{box-shadow:var(--dsw-elevation-panel),0 0 0 1.5px var(--dsw-alias-brand-accent)}.chm-box textarea{display:block;width:100%;box-sizing:border-box;border:0;background:transparent;resize:none;padding:14px 16px 4px;font:400 var(--dsx-fs-body)/1.55 var(--dsw-font-family);color:var(--dsw-alias-label-primary);min-height:48px;max-height:160px;outline:none}.chm-box textarea::placeholder{color:var(--dsw-alias-label-tertiary)}',
    '.chm-bar{display:flex;align-items:center;gap:4px;padding:4px 8px 8px}.chm-bar .sp{flex:1}.chm-bud{display:flex;align-items:center;gap:6px;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;min-width:0;white-space:nowrap;margin-right:6px}.chm-bud .bar{width:44px}.chm-hint{max-width:720px;margin:6px auto 0;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);text-align:center}.chm-modes .pill{white-space:nowrap}.chm-modes{display:flex;gap:2px;margin-left:4px}',
    '.chm-pick{position:absolute;left:36px;bottom:calc(100% - 12px);width:min(330px,calc(100% - 72px));z-index:30;animation:chm-pop .14s var(--dsx-ease)}@keyframes chm-pop{from{opacity:0;transform:translateY(4px)}}.chm-pick .it{display:flex;align-items:center;gap:10px;padding:6px 8px;border-radius:var(--dsw-radius-md);cursor:pointer;font-size:var(--dsx-fs-dense)}.chm-pick .it[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-hover)}.chm-pick .it small{display:block;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary)}.chm-pick .it .lv{margin-left:auto}.chm-pick .lb{font-size:var(--dsx-fs-caption);font-weight:var(--dsx-fw-medium);color:var(--dsw-alias-label-tertiary);padding:6px 8px 2px}',
    '.chm-side{overflow:auto;padding:12px 16px;display:flex;flex-direction:column;gap:20px;scrollbar-width:thin;min-height:0}.chm-side h3{margin:0 0 4px;font-size:var(--dsx-fs-meta);font-weight:var(--dsx-fw-medium);color:var(--dsw-alias-label-tertiary)}.chm-mem{display:flex;align-items:center;gap:10px;padding:6px 0;font-size:var(--dsx-fs-dense)}.chm-mem .tx{flex:1;min-width:0;line-height:1.3}.chm-mem small{display:block;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary)}.chm-pr{font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);white-space:nowrap;min-width:36px;text-align:right}.chm-pin{display:flex;gap:8px;align-items:center;font-size:var(--dsx-fs-dense);padding:5px 0;color:var(--dsw-alias-label-secondary)}',
    '.chm-skel{display:grid;grid-template-columns:28px 1fr;gap:12px}.chm-state{display:grid;place-items:center;height:100%;min-height:300px}',
    '.chm.is-mid{grid-template-columns:208px 0 minmax(0,1fr) 0 0}.chm.is-mid .chm-side,.chm.is-mid .vr.v2{display:none}',
    '.chm.is-narrow{grid-template-columns:minmax(0,1fr)}.chm.is-narrow .vr,.chm.is-narrow .chm-side{display:none}.chm.is-narrow.show-thread .chm-list{display:none}.chm.is-narrow:not(.show-thread) .chm-main{display:none}.chm.is-narrow .chm-back{display:inline-grid}.chm.is-narrow .chm-scroll{padding:8px 14px}.chm.is-narrow .chm-comp{padding:6px 12px 10px}.chm.is-narrow .chm-hint{display:none}.chm.is-narrow .chm-demo{padding:6px 14px}.chm.is-narrow .chm-li{height:48px}.chm.is-narrow .chm-bud{display:none}.chm-demo .seg button{white-space:nowrap;flex:none}.chm-demo .btn{white-space:nowrap}.chm.is-narrow .ks{display:none}.chm.is-narrow .btn--sm,.chm.is-narrow .iconbtn{min-height:44px}'
  ].join(''));

  var ROSTER = [
    { id: 'xi', k: 'a_xi', role: 'roleXi', agent: 1, pres: 'running', lvl: 1, hue: 200 }, { id: 'al', k: 'a_al', role: 'roleAl', agent: 1, pres: 'online', lvl: 2, hue: 150 }, { id: 'nw', k: 'a_nw', role: 'roleNw', agent: 1, pres: 'paused', lvl: 1, hue: 70 },
    { id: 'zy', k: 'p_zy', role: 'roleZy', pres: 'online', hue: 30 }, { id: 'sy', k: 'p_sy', role: 'roleSy', pres: 'offline', hue: 330 }, { id: 'me', k: 'me', role: 'roleMe', pres: 'online', hue: 300 }
  ];
  function person(id) { return ROSTER.filter(function (r) { return r.id === id; })[0]; }
  var PRES = { online: 'online', running: 'running', paused: 'paused', offline: 'offl' };
  function av(id, size) { var p = person(id); return U.avatar(S(p.k), { agent: p.agent, presence: p.pres, hue: p.hue, size: size || '' }); }
  var REPLY = { xi: 'st', al: 'reply1', nw: 'reply3' };

  SC.register({
    id: 'chat', group: 'collab', icon: 'message', title: { zh: '对话与频道', en: 'Chat & channels' },
    desc: { zh: '频道与线程：流式回复、折叠的工具调用、内联审批预览、@ 提及与在线状态', en: 'Channels and threads: streaming replies, collapsed tool calls, inline approval preview, @mentions and presence' }, keywords: 'chat channel thread stream approval mention presence message',
    render: function (el) {
      var mode = 'normal', chan = 'c2', showThread = true, openTools = {}, aprState = 'pending', aprUntil = 0, extraMsgs = [], stream = null, timers = [], picker = null, cmode = 'ask', budgetUsed = 1.2, budgetCap = 5, content, nid = 1;
      function later(fn, ms) { var t = setTimeout(fn, ms); timers.push(t); return t; }
      function clearTimers() { timers.forEach(clearTimeout); timers = []; }
      function mn(txt) { return esc(txt).replace(/@([^\s，,。.！!？?]+)/g, '<span class="chm-mn">@$1</span>'); }
      function cites(txt) { return esc(txt).replace(/\[(\d)\]/g, '<button class="chm-cite" type="button" aria-label="' + esc(SC.L('来源 ', 'Source ')) + '$1">$1</button>'); }
      function msgShell(id, body, time, who) {
        var p = person(who);
        if (who === 'me') return '<article class="chm-me" data-id="' + id + '" aria-label="' + esc(S(p.k)) + '"><div class="blk">' + body + '</div><time>' + time + '</time></article>';
        return '<article class="chm-msg" data-id="' + id + '" aria-label="' + esc(S(p.k)) + '">' + av(who) + '<div><div class="hd"><b>' + esc(S(p.k)) + '</b>' + (p.agent ? '<span class="tag tag--info">' + esc(S('agentTag')) + '</span>' : '') + '<time>' + time + '</time></div><div class="bd">' + body + '</div></div></article>';
      }
      function toolsBlock(key, n, secs, rows) {
        var open = !!openTools[key];
        return '<div class="chm-tools' + (open ? ' is-open' : '') + '"><button class="tl-h" type="button" data-tools="' + key + '" aria-expanded="' + open + '">' + I(rows[0][0], 14) + '<span class="sum"><b>' + esc(S('toolsUsed', { n: n })) + '</b> · <span class="num">' + esc(S('secs', { s: secs })) + '</span></span>' + I('chevron-down', 14, 'chev') + '</button><div class="chm-tl">' +
          rows.map(function (r) { return '<div class="chm-t' + (r[5] ? ' is-fail' : '') + '">' + I(r[5] ? 'alert-circle' : 'check-circle') + '<code>' + esc(r[1]) + '</code><span class="ms">' + esc(r[4]) + '</span><div class="ar">' + esc(r[2]) + '</div><div class="rs">' + esc(r[3]) + '</div></div>'; }).join('') + '</div></div>';
      }
      function lumenTools(key) { return toolsBlock(key, 2, '2.1', [['search', 'web.search', '{ q: "Lumen v3 pricing" }', SC.L('读取 5 个来源', 'Read 5 sources'), '1.2s'], ['clipboard', 'docs.compare', '{ ours: "Atlas", theirs: "Lumen v3" }', SC.L('已写入对比表', 'Comparison table written'), '0.9s']]); }
      function aprBlock() {
        var steps = [S('st1'), S('st2'), S('st3')];
        if (aprState === 'pending') {
          return '<div class="well chm-ap" id="chm-ap" tabindex="0" role="group" aria-label="' + esc(S('intent') + ': ' + S('aprWhat')) + '"><div class="top">' + I('shield-check', 16) + '<div><b>' + esc(S('aprWhat')) + '</b><small>' + esc(S('aprWhy')) + '</small></div></div>' +
            '<ol aria-label="' + esc(S('plan')) + '">' + steps.map(function (s, i) { return '<li class="' + (i === 0 ? 'is-done' : '') + '"><i></i><span>' + esc(s) + '</span></li>'; }).join('') + '</ol>' +
            '<dl class="kv"><dt>' + esc(S('scope')) + '</dt><dd>' + esc(S('scopeV')) + '</dd><dt>' + esc(S('cost')) + '</dt><dd class="num">¥ 0.18</dd><dt>' + esc(S('rev')) + '</dt><dd>' + esc(S('revV')) + '</dd></dl>' +
            '<div class="acts"><button class="btn btn--primary btn--sm" type="button" data-apr="approve">' + I('check', 14) + esc(S('approve')) + '</button><button class="btn btn--outline btn--sm" type="button" data-apr="edit">' + I('edit', 14) + esc(S('edit')) + '</button><button class="btn btn--outline btn--sm" type="button" data-apr="ask">' + esc(S('ask')) + '</button><button class="btn btn--ghost btn--sm" type="button" data-apr="reject">' + esc(S('reject')) + '</button><span class="ks">' + esc(S('shortcuts')) + '</span></div></div>';
        }
        var ok = aprState === 'approved';
        return '<div class="chm-ap" id="chm-ap"><div class="dec">' + (ok ? '<span class="tag tag--ok">' + I('check', 12) + esc(S('approved')) + '</span>' : aprState === 'undone' ? '<span class="tag">' + esc(S('undone')) + '</span>' : '<span class="tag tag--bad">' + I('x', 12) + esc(S('rejected')) + '</span>') + '<span>' + esc(S('aprWhat')) + '</span>' +
          (ok ? '<span class="tm">' + esc(S('undoWin', { m: Math.max(1, Math.ceil((aprUntil - Date.now()) / 60000)) })) + '</span><button class="btn btn--ghost btn--sm" type="button" data-apr="undo">' + I('undo', 14) + esc(S('undo')) + '</button>' : '') + '</div></div>';
      }
      function seedHTML() {
        var h = '<div class="chm-day">' + esc(S('today')) + '</div>';
        h += msgShell('m1', '<p>' + mn(S('u1')) + '</p>', '09:42', 'me');
        h += msgShell('m2', toolsBlock('t1', 4, '3.2', [['search', 'crm.query_customers', '{ renewal_rate: "<90%", segment: "SMB" }', SC.L('3 条记录：星河教育、澜山咨询、云杉设计', '3 records: Galaxy Edu, Lanshan Consulting, Yunshan Design'), '0.9s'], ['clipboard', 'contracts.fill_template', '{ template: "renewal-2026", customers: 3 }', SC.L('已生成 3 份草稿（PDF）', '3 drafts generated (PDF)'), '1.4s'], ['calendar', 'calendar.find_slot', '{ owner: "林知夏", within: "7d" }', SC.L('周四 10:30 可做续约沟通', 'Thursday 10:30 is free for the renewal call'), '0.5s'], ['shield-check', 'policy.check', '{ action: "send_external_email" }', SC.L('需要人工批准（L2 授权）', 'Human approval required (L2 authority)'), '0.4s']]) + '<p>' + esc(S('a1')) + '</p>' + aprBlock(), '09:43', 'al');
        if (aprState === 'approved' || aprState === 'undone') h += msgShell('m3', '<p>' + esc(aprState === 'approved' ? S('a1done') : S('undone')) + '</p>', '09:44', 'al');
        h += msgShell('m4', '<p>' + esc(S('n1t')) + '</p>', '10:05', 'nw');
        h += msgShell('m5', '<p>' + mn(S('u2')) + '</p>', '10:12', 'me');
        if (mode === 'error') {
          h += msgShell('m6', toolsBlock('t2', 2, '7.6', [['search', 'web.search', '{ q: "Lumen v3 pricing" }', SC.L('5 个结果', '5 results'), '1.2s'], ['globe', 'competitors.fetch', '{ url: "lumen.example/pricing" }', SC.L('失败：HTTP 503（已重试 2 次）', 'Failed: HTTP 503 (retried twice)'), '6.4s', 1]]) + '<div class="notice notice--bad" role="alert">' + I('alert-triangle') + '<div class="grow"><b style="font-weight:500">' + esc(S('toolErr')) + '</b> ' + esc(S('toolErrD')) + '</div><button class="btn btn--outline btn--sm" type="button" data-retry>' + I('refresh', 14) + esc(S('retry')) + '</button></div>' +
            '<div class="notice notice--warn" role="status">' + I('wallet') + '<div class="grow"><b style="font-weight:500">' + esc(S('budgetT')) + '</b> ' + esc(S('budgetD')) + '</div><button class="btn btn--outline btn--sm" type="button" data-raise>' + esc(S('raise')) + '</button></div>', '10:13', 'xi');
        } else if (!stream && !extraMsgs.some(function (x) { return x.tools; })) {
          h += msgShell('m6', lumenTools('t3') + '<p>' + cites(S('st')) + '</p><div class="chm-src"><span>' + I('link', 12) + '[1] ' + esc(S('src1')) + '</span><span>' + I('link', 12) + '[2] ' + esc(S('src2')) + '</span></div>', '10:13', 'xi');
        }
        return h;
      }
      function extraHTML() {
        return extraMsgs.map(function (m) {
          return msgShell(m.id, (m.tools ? lumenTools(m.id) : '') + '<p>' + (m.who === 'me' ? mn(m.text) : cites(m.text)) + '</p>' + (m.stopped ? '<div class="t-meta">' + esc(S('stopped')) + '</div>' : ''), m.time, m.who);
        }).join('');
      }
      function streamHTML() {
        if (!stream) return '';
        var body = '';
        if (stream.phase === 'think') body = '<div class="chm-run"><span class="dot" aria-hidden="true"></span>' + esc(S('thinking')) + '</div>';
        else if (stream.phase === 'tool') body = '<div class="chm-run"><span class="dot" aria-hidden="true"></span>' + esc(S('x1t')) + ' · ' + esc(S('x1r')) + '</div>';
        else body = (stream.tools ? lumenTools('ts') : '') + '<p id="chm-stream-t" class="chm-cursor">' + esc(stream.text) + '</p>';
        return msgShell('stream', body, S('now'), stream.who);
      }
      function threadHTML() {
        if (mode === 'loading') return '<div class="chm-col" aria-label="loading">' + [1, 2, 3, 4].map(function (i) { return '<div class="chm-skel"><span class="skel" style="width:24px;height:24px;border-radius:6px"></span><div style="display:grid;gap:8px"><span class="skel" style="width:' + (90 + i * 18) + 'px"></span><span class="skel" style="width:' + (60 + (i % 2) * 30) + '%"></span>' + (i % 2 ? '<span class="skel" style="width:46%"></span>' : '') + '</div></div>'; }).join('') + '</div>';
        if (chan === 'c4' || mode === 'empty') return '<div class="chm-state"><div class="empty">' + I('hash', 20, 'ic--lg') + '<div class="t-title">' + esc(S('emptyT')) + '</div><div style="max-width:44ch">' + esc(S('emptyD')) + '</div><button class="btn btn--outline" type="button" data-fillmention>' + I('at', 14) + esc(S('emptyBtn')) + '</button></div></div>';
        return '<div class="chm-col" id="chm-col">' + seedHTML() + extraHTML() + streamHTML() + '</div>';
      }
      function listHTML() {
        function li(id, icon, label, badge) { return '<button class="chm-li' + (badge ? ' is-unread' : '') + '" type="button" data-chan="' + id + '" aria-current="' + (chan === id) + '">' + icon + '<span class="n">' + esc(label) + '</span>' + (badge ? '<span class="nav__count nav__count--hot">' + badge + '</span>' : '') + '</button>'; }
        return '<div><h2>' + esc(S('channels')) + '</h2>' + li('c1', I('hash', 15), S('c1'), 0) + li('c2', I('hash', 15), S('c2'), 0) + li('c3', I('hash', 15), S('c3'), 0) + li('c4', I('hash', 15), S('c4'), 0) + '</div>' +
          '<div><h2>' + esc(S('agents')) + '</h2>' + ['xi', 'al', 'nw'].map(function (id) { return li('d-' + id, av(id, 'xs'), S(person(id).k), 0); }).join('') + '</div>' +
          '<div><h2>' + esc(S('people')) + '</h2>' + ['zy', 'sy'].map(function (id) { return li('d-' + id, av(id, 'xs'), S(person(id).k), 0); }).join('') + '</div>';
      }
      function isDm() { return chan.slice(0, 2) === 'd-'; }
      function titleOf() { return isDm() ? S(person(chan.slice(2)).k) : '# ' + S(chan); }
      function headHTML() {
        var dm = isDm(), p = dm ? person(chan.slice(2)) : null;
        return '<button class="iconbtn chm-back" type="button" data-back aria-label="' + esc(S('back')) + '">' + I('chevron-left', 18) + '</button><div class="grow"><h1>' + (dm ? av(p.id, 'xs') : '') + esc(titleOf()) + '</h1><div class="tp">' + esc(dm ? S(p.role) + ' · ' + S(PRES[p.pres]) : S('topic')) + '</div></div>' + (dm ? '' : U.avatars([{ name: S('a_xi'), agent: true, hue: 200 }, { name: S('a_al'), agent: true, hue: 150 }, { name: S('a_nw'), agent: true, hue: 70 }, { name: S('p_zy'), hue: 30 }, { name: S('me'), hue: 300 }], 4));
      }
      function sideHTML() {
        return '<div><h3>' + esc(S('members')) + '</h3>' + ROSTER.map(function (p) { return '<div class="chm-mem">' + av(p.id) + '<div class="tx"><b style="font-weight:500">' + esc(S(p.k)) + '</b><small>' + esc(S(p.role)) + '</small></div>' + (p.agent ? '<span class="tag tag--outline num">' + esc(S('lvl', { n: p.lvl })) + '</span>' : '') + '<span class="chm-pr">' + esc(S(PRES[p.pres])) + '</span></div>'; }).join('') + '</div>' +
          '<div><h3>' + esc(S('ctx')) + '</h3><dl class="kv"><dt>' + esc(S('ctxCost')) + '</dt><dd class="num">¥ ' + budgetUsed.toFixed(2) + '</dd><dt>' + esc(S('ctxRuns')) + '</dt><dd class="num">3</dd><dt>' + esc(S('ctxPending')) + '</dt><dd class="num">' + (aprState === 'pending' ? 1 : 0) + '</dd></dl></div>' +
          '<div><h3>' + esc(S('pinned')) + '</h3><div class="chm-pin">' + I('paperclip', 14) + esc(S('pin1')) + '</div><div class="chm-pin">' + I('paperclip', 14) + esc(S('pin2')) + '</div></div>';
      }
      function demoHTML() {
        var segs = [['normal', 'sNormal'], ['loading', 'sLoad'], ['empty', 'sEmpty'], ['error', 'sErr']];
        return '<span>' + esc(S('demo')) + '</span><div class="seg" role="group" aria-label="' + esc(S('demo')) + '">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div><button class="btn btn--ghost btn--sm" type="button" data-replay aria-label="' + esc(S('replay')) + '">' + I('play', 14) + '<span>' + esc(S('replay')) + '</span></button>';
      }
      function composerHTML() {
        var ph = isDm() ? S('composerPhAgent', { a: S(person(chan.slice(2)).k) }) : S('composerPh'), busy = !!stream, pct = Math.min(100, Math.round(budgetUsed / budgetCap * 100));
        return '<div class="chm-box"><textarea id="chm-ta" rows="1" aria-label="' + esc(ph) + '" placeholder="' + esc(ph) + '" role="combobox" aria-expanded="false" aria-controls="chm-pick" aria-autocomplete="list"></textarea><div class="chm-bar"><button class="iconbtn" type="button" title="' + esc(S('attach')) + '" aria-label="' + esc(S('attach')) + '">' + I('paperclip') + '</button><button class="iconbtn" type="button" data-at title="' + esc(S('mention')) + '" aria-label="' + esc(S('mention')) + '">' + I('at') + '</button>' +
          '<div class="chm-modes" role="radiogroup" aria-label="' + esc(S('mode')) + '">' + [['ask', 'mAsk', 'modeAsk'], ['plan', 'mPlan', 'modePlan'], ['act', 'mAct', 'modeAct']].map(function (m) { return '<button class="pill" type="button" role="radio" data-cmode="' + m[0] + '" aria-checked="' + (cmode === m[0]) + '" aria-pressed="' + (cmode === m[0]) + '" title="' + esc(S(m[2])) + '">' + esc(S(m[1])) + '</button>'; }).join('') + '</div><span class="sp"></span>' +
          '<div class="chm-bud" role="meter" aria-label="' + esc(S('budget')) + '" aria-valuenow="' + budgetUsed.toFixed(2) + '" aria-valuemin="0" aria-valuemax="' + budgetCap + '"><div class="bar' + (pct >= 100 ? '' : pct >= 75 ? ' bar--warn' : '') + '"><i style="width:' + pct + '%' + (pct >= 100 ? ';background:var(--dsw-alias-state-error-primary)' : '') + '"></i></div><span>¥' + budgetUsed.toFixed(2) + ' / ¥' + budgetCap + '</span></div>' +
          (busy ? '<button class="btn btn--outline btn--sm btn--danger" type="button" data-stop>' + I('stop', 14) + esc(S('stop')) + '</button>' : '<button class="btn btn--primary btn--sm" type="button" data-send aria-label="' + esc(S('send')) + '">' + I('send', 14) + esc(S('send')) + '</button>') + '</div></div><div class="chm-hint">' + esc(S('enterHint')) + '</div>';
      }
      function shellView() {
        var cw = content.getBoundingClientRect().width; content.innerHTML = '<div class="chm' + (showThread ? ' show-thread' : '') + (cw < 900 ? ' is-narrow' : cw < 1100 ? ' is-mid' : '') + '"><nav class="chm-list" aria-label="' + esc(S('channels')) + '">' + listHTML() + '</nav><span class="vr"></span><section class="chm-main" aria-label="' + esc(titleOf()) + '"><div class="chm-demo">' + demoHTML() + '</div><header class="chm-head">' + headHTML() + '</header><div class="chm-scroll" id="chm-scroll" role="log" aria-busy="' + (mode === 'loading') + '">' + threadHTML() + '</div><div class="chm-comp" id="chm-comp">' + composerHTML() + '</div><div aria-live="polite" id="chm-live" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"></div></section><span class="vr v2"></span><aside class="chm-side" aria-label="' + esc(S('members')) + '" id="chm-side">' + sideHTML() + '</aside></div>';
        var sc = $('#chm-scroll', content); if (sc) sc.scrollTop = sc.scrollHeight;
      }
      function refreshThread(keepScroll) {
        var sc = $('#chm-scroll', content); if (!sc) return; var st = sc.scrollTop;
        sc.innerHTML = threadHTML(); sc.scrollTop = keepScroll ? st : sc.scrollHeight; $('#chm-side', content).innerHTML = sideHTML();
      }
      function autosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight) + 'px'; }
      function refreshComposer() { var ta = $('#chm-ta', content), v = ta ? ta.value : '', foc = ta && document.activeElement === ta; $('#chm-comp', content).innerHTML = composerHTML(); var n = $('#chm-ta', content); if (n) { n.value = v; autosize(n); if (foc) n.focus(); } }

      function startStream(who, tools, fullText) {
        stopStream(true);
        var text = fullText || S(REPLY[who] || 'reply2');
        stream = { who: who, phase: tools ? 'tool' : 'think', text: '', tools: tools };
        refreshThread(); refreshComposer();
        var i = 0;
        function type() {
          if (!stream) return;
          var first = stream.phase !== 'text'; stream.phase = 'text';
          if (first) refreshThread();
          var node = $('#chm-stream-t', content); i += 2 + (i % 3 === 0 ? 1 : 0); stream.text = text.slice(0, i);
          if (node) node.textContent = stream.text;
          var sc = $('#chm-scroll', content); if (sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160) sc.scrollTop = sc.scrollHeight;
          if (i < text.length) later(type, 26); else finishStream(text);
        }
        later(type, tools ? 1500 : 700);
      }
      function finishStream(text) {
        var s = stream; stream = null; budgetUsed = Math.min(budgetCap, budgetUsed + 0.34);
        extraMsgs.push({ id: 'x' + (nid++), who: s.who, text: text, time: S('now'), tools: s.tools });
        refreshThread(); refreshComposer();
        var lv = $('#chm-live', content); if (lv) lv.textContent = S('live', { a: S(person(s.who).k) });
      }
      function stopStream(silent) {
        if (!stream) return;
        clearTimers(); var s = stream; stream = null;
        if (!silent) { if (s.text) extraMsgs.push({ id: 'x' + (nid++), who: s.who, text: s.text, time: S('now'), stopped: true, tools: s.tools }); refreshThread(); refreshComposer(); }
      }

      function pickerCandidates(q) { q = q.toLowerCase(); return ROSTER.filter(function (p) { return p.id !== 'me' && (!q || S(p.k).toLowerCase().indexOf(q) >= 0 || p.id.indexOf(q) === 0); }); }
      function closePicker() { picker = null; var n = $('#chm-pick', content); if (n) n.remove(); var ta = $('#chm-ta', content); if (ta) { ta.setAttribute('aria-expanded', 'false'); ta.removeAttribute('aria-activedescendant'); } }
      function renderPicker() {
        var ta = $('#chm-ta', content), host = $('#chm-comp', content); if (!picker) return;
        var list = pickerCandidates(picker.q); if (picker.sel >= list.length) picker.sel = Math.max(0, list.length - 1);
        var n = $('#chm-pick', content); if (!n) { n = document.createElement('div'); n.id = 'chm-pick'; n.className = 'menu chm-pick'; n.setAttribute('role', 'listbox'); n.setAttribute('aria-label', S('pickerLabel')); host.appendChild(n); }
        n.innerHTML = list.length ? '<div class="lb">' + esc(S('mention')) + '</div>' + list.map(function (p, i) { return '<div class="it" role="option" id="chm-opt-' + p.id + '" data-pick="' + p.id + '" aria-selected="' + (i === picker.sel) + '">' + av(p.id, 'sm') + '<div><b style="font-weight:500">' + esc(S(p.k)) + '</b><small>' + esc(S(p.role)) + ' · ' + esc(S(PRES[p.pres])) + '</small></div>' + (p.agent ? '<span class="lv tag tag--outline">' + esc(S('lvl', { n: p.lvl }) + ' ' + S('lvl' + p.lvl)) + '</span>' : '') + '</div>'; }).join('') : '<div class="t-meta" style="padding:10px">' + esc(S('noMatch')) + '</div>';
        ta.setAttribute('aria-expanded', 'true'); if (list[picker.sel]) ta.setAttribute('aria-activedescendant', 'chm-opt-' + list[picker.sel].id);
      }
      function updatePicker(ta) {
        var pos = ta.selectionStart, m = /(^|\s)@([^\s@]*)$/.exec(ta.value.slice(0, pos));
        if (!m) { closePicker(); return; }
        picker = { q: m[2], sel: picker ? picker.sel : 0, at: pos - m[2].length - 1 }; renderPicker();
      }
      function choose(id) {
        var ta = $('#chm-ta', content), p = person(id), pos = ta.selectionStart, ins = '@' + S(p.k) + ' ';
        ta.value = ta.value.slice(0, picker.at) + ins + ta.value.slice(pos); var np = picker.at + ins.length; ta.setSelectionRange(np, np); closePicker(); autosize(ta); ta.focus();
      }

      function send() {
        var ta = $('#chm-ta', content), v = ta.value.trim(); if (!v || stream) return;
        extraMsgs.push({ id: 'x' + (nid++), who: 'me', text: v, time: S('now') });
        ta.value = ''; autosize(ta); closePicker();
        var who = 'xi', hit = ROSTER.filter(function (p) { return p.agent && v.indexOf('@' + S(p.k)) >= 0; })[0];
        if (hit) who = hit.id; else if (isDm()) who = chan.slice(2);
        if (isDm() && !person(chan.slice(2)).agent) { refreshThread(); return; }
        if (person(who).pres === 'paused') { refreshThread(); SC.toast({ title: S('offline'), desc: S('offlineD'), tone: 'warning' }); return; }
        var cmp = who === 'xi' && /Lumen|竞品|对比|compare/i.test(v);
        refreshThread(); startStream(who, cmp, cmp ? S('st') : null);
      }
      function decide(kind) {
        if (kind === 'approve') { aprState = 'approved'; aprUntil = Date.now() + 15 * 60000; budgetUsed += 0.18; SC.toast({ title: S('approved'), desc: S('aprWhat'), tone: 'success', action: { label: S('undo'), onClick: function () { decide('undo'); } } }); }
        else if (kind === 'reject') { aprState = 'rejected'; SC.toast({ title: S('rejected'), desc: S('aprWhat'), tone: 'info' }); }
        else if (kind === 'undo') { aprState = 'undone'; SC.toast({ title: S('undone'), tone: 'info' }); }
        else { SC.toast({ title: S(kind), desc: S('draftOpen'), tone: 'info' }); return; }
        refreshThread(true); refreshComposer();
      }
      function runStream() { later(function () { startStream('xi', true, S('st')); }, 450); }

      content = SC.mountShell(el, { active: 'chat', title: S('title'), actions: '<button class="iconbtn" type="button" aria-label="' + esc(SC.t('shell.notif')) + '" title="' + esc(SC.t('shell.notif')) + '">' + I('bell') + '</button>' });
      content.style.overflow = 'hidden'; shellView(); runStream();
      var ro = new ResizeObserver(function () { var r = $('.chm', content); if (!r) return; var w = content.getBoundingClientRect().width; r.classList.toggle('is-narrow', w < 900); r.classList.toggle('is-mid', w >= 900 && w < 1100); }); ro.observe(content);

      el.addEventListener('click', function (e) {
        var b = e.target.closest('button,.it'); if (!b || !content.contains(b)) return;
        if (b.dataset.m) { mode = b.dataset.m; clearTimers(); stream = null; if (mode === 'normal') { aprState = 'pending'; extraMsgs = []; } shellView(); if (mode === 'normal') runStream(); return; }
        if (b.hasAttribute('data-replay')) { mode = 'normal'; chan = 'c2'; clearTimers(); stream = null; extraMsgs = []; shellView(); runStream(); return; }
        if (b.dataset.chan) { chan = b.dataset.chan; showThread = true; clearTimers(); stream = null; if (mode === 'loading') mode = 'normal'; shellView(); var ta = $('#chm-ta', content); if (ta && el.getBoundingClientRect().width > 900) ta.focus(); return; }
        if (b.hasAttribute('data-back')) { showThread = false; shellView(); return; }
        if (b.dataset.tools) { var k = b.dataset.tools; openTools[k] = !openTools[k]; b.closest('.chm-tools').classList.toggle('is-open', openTools[k]); b.setAttribute('aria-expanded', openTools[k]); return; }
        if (b.dataset.apr) { decide(b.dataset.apr); return; }
        if (b.hasAttribute('data-send')) { send(); return; }
        if (b.hasAttribute('data-stop')) { stopStream(); return; }
        if (b.dataset.cmode) { cmode = b.dataset.cmode; refreshComposer(); return; }
        if (b.hasAttribute('data-at')) { var t2 = $('#chm-ta', content); t2.focus(); t2.value += (t2.value && !/\s$/.test(t2.value) ? ' ' : '') + '@'; t2.setSelectionRange(t2.value.length, t2.value.length); updatePicker(t2); return; }
        if (b.hasAttribute('data-fillmention')) { var t3 = $('#chm-ta', content); t3.focus(); t3.value = '@' + S('a_xi') + ' '; autosize(t3); return; }
        if (b.hasAttribute('data-retry')) { mode = 'normal'; clearTimers(); extraMsgs = []; shellView(); SC.toast({ title: S('retried'), tone: 'success' }); runStream(); return; }
        if (b.hasAttribute('data-raise')) { budgetCap = 10; mode = 'normal'; shellView(); SC.toast({ title: S('raised'), tone: 'success' }); return; }
        if (b.dataset.pick) { choose(b.dataset.pick); return; }
        if (b.classList.contains('chm-cite')) SC.toast({ title: S('srcPrev'), desc: b.textContent === '1' ? S('src1') : S('src2'), tone: 'info' });
      });
      el.addEventListener('mousedown', function (e) { if (e.target.closest('.chm-pick')) e.preventDefault(); });
      el.addEventListener('input', function (e) { if (e.target.id === 'chm-ta') { autosize(e.target); updatePicker(e.target); } });
      el.addEventListener('keydown', function (e) {
        var t = e.target;
        if (t.id === 'chm-ta') {
          if (picker) {
            var list = pickerCandidates(picker.q);
            if (e.key === 'ArrowDown') { e.preventDefault(); picker.sel = Math.min(list.length - 1, picker.sel + 1); renderPicker(); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); picker.sel = Math.max(0, picker.sel - 1); renderPicker(); return; }
            if ((e.key === 'Enter' || e.key === 'Tab') && list[picker.sel]) { e.preventDefault(); choose(list[picker.sel].id); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); return; }
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); return; }
          if (e.key === 'Escape' && stream) { e.preventDefault(); stopStream(); }
          return;
        }
        if (t.id === 'chm-ap' && !e.metaKey && !e.ctrlKey && aprState === 'pending') { var k = e.key.toLowerCase(); if (k === 'y') { e.preventDefault(); decide('approve'); } else if (k === 'n') { e.preventDefault(); decide('reject'); } }
      });
      return function () { clearTimers(); stream = null; ro.disconnect(); };
    }
  });
})();
