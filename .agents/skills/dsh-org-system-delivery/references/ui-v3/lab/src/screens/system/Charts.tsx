/** Charts: the data-visualization kit with realistic bilingual sample data in a bento layout. */
import { useState, type CSSProperties, type ReactNode } from 'react'
import { defineDict, useFormat } from '../../i18n/index.ts'
import {
  AreaChart, BarChart, BarList, DonutChart, Funnel, Gauge, Heatmap, LineChart, ProgressBar, RadarChart, RadialProgress, Sparkline, Tracker, type HeatDatum, type TrackerItem,
} from '../../ds/charts/index.ts'
import { useTx } from './demo.tsx'
import { PreviewControls } from './PreviewControls.tsx'
import css from './Charts.module.css'

defineDict('system', { 'charts.title': 'Charts' }, { 'charts.title': '图表' })

const cost = [42, 51, 47, 63, 58, 72, 66, 81, 77, 69, 88, 94, 86, 102]
const costPrev = [38, 40, 45, 44, 50, 49, 55, 58, 61, 60, 64, 70, 69, 74]
const done = [18, 24, 21, 33, 29, 41, 37, 45, 39, 52, 48, 57]
const success = [92.1, 93.4, 91.8, 94.6, 95.2, 94.1, 96.3, 95.8, 97.1, 96.4, 97.6, 98.2, 97.4, 98.5]
const rate = (i: number): number => ((i * 7919 + 13) % 100) / 100

function Card({ title, sub, span = 6, action, children }: { title: string; sub?: string; span?: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={css.card} style={{ '--span': span } as CSSProperties} data-w={span}>
      <header className={css.cardHead}><div><h2 className={css.cardTitle}>{title}</h2>{sub !== undefined && <p className={css.cardSub}>{sub}</p>}</div>{action}</header>
      {children}
    </section>
  )
}

function Kpi({ label, value, delta, good = true, data, color, span = 3 }: { label: string; value: string; delta: string; good?: boolean; data: readonly number[]; color: string; span?: number }) {
  return (
    <section className={css.card} style={{ '--span': span } as CSSProperties} data-w={span}>
      <div className={css.kpi}>
        <p className={css.cardSub}>{label}</p>
        <div className={css.kpiRow}><span className={css.big}>{value}</span><span className={`${css.delta} ${good ? css.good : css.bad}`}>{delta}</span></div>
      </div>
      <div className={css.kpiFoot}><Sparkline data={data} height={40} color={color} ariaLabel={label} /></div>
    </section>
  )
}

/** The Charts catalog screen body. */
export function Charts() {
  const tx = useTx()
  const f = useFormat()
  const money = (v: number): string => f.num(v, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  const pctFmt = (v: number): string => `${f.num(v, { maximumFractionDigits: 1 })}%`
  const days = (n: number): string[] => Array.from({ length: n }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - (n - 1 - i)); return f.date(d, 'monthDay') })
  const d14 = days(14)
  const [hiddenSeries, setHiddenSeries] = useState<string[]>([])

  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(f.lang === 'zh' ? 'zh-CN' : 'en', { weekday: 'short' }).format(new Date(2024, 0, 1 + i)))
  const heat: HeatDatum[] = Array.from({ length: 182 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (181 - i))
    const weekend = d.getDay() === 0 || d.getDay() === 6
    const base = rate(i) * (weekend ? 3 : 12)
    return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, value: Math.round(base * (0.4 + 0.6 * Math.sin(i / 17) ** 2)) }
  })
  const uptime: TrackerItem[] = Array.from({ length: 60 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (59 - i))
    const status = i === 12 || i === 41 ? 'down' : i === 27 || i === 28 || i === 52 ? 'warn' : i < 3 ? 'none' : 'ok'
    return { status, label: f.date(d, 'long'), detail: status === 'ok' ? '99.98%' : status === 'warn' ? '97.4%' : status === 'down' ? '91.2%' : '' }
  })

  return (
    <div className={css.page}>
      <header className={css.head}>
        <h1 className={css.title}>{tx('Charts', '图表')}</h1>
        <p className={css.lead}>{tx('Pure SVG chart kit with tooltips, keyboard navigation, entrance animation and light/dark colours. Hover any chart, or Tab into it and use the arrow keys; click legend chips to toggle series.', '纯 SVG 图表套件：悬停提示、键盘导航、入场动画，浅色与深色均适配。可悬停任意图表，或用 Tab 进入后用方向键浏览；点击图例可切换系列。')}</p>
        <PreviewControls />
      </header>

      <div className={css.bento}>
        <Kpi label={tx('Agent spend (14d)', '智能体花费（14 天）')} value={money(cost.reduce((a, b) => a + b, 0) * 10)} delta="+12.4%" good={false} data={cost} color="indigo" />
        <Kpi label={tx('Tasks done', '已完成任务')} value="1,284" delta="+8.1%" data={done} color="emerald" />
        <Kpi label={tx('Run success', '运行成功率')} value="98.5%" delta="+1.2%" data={success} color="teal" />
        <Kpi label={tx('Open incidents', '未解决事件')} value="3" delta="-2" data={[7, 6, 8, 5, 6, 4, 5, 3, 4, 3]} color="rose" />

        <Card span={8} title={tx('Agent cost per day', '智能体每日成本')} sub={tx('Last 14 days vs previous period', '近 14 天与上一周期对比')}>
          <AreaChart height={260} categories={d14} format={money}
            series={[{ id: 'cur', label: tx('This period', '本周期'), data: cost.map((v) => v * 10), color: 'indigo' }, { id: 'prev', label: tx('Previous', '上一周期'), data: costPrev.map((v) => v * 10), color: 'slate', dashed: true }]} />
        </Card>
        <Card span={4} title={tx('Spend by category', '按类别花费')} sub={tx('This month', '本月')}>
          <DonutChart format={money} centerLabel={tx('Total spend', '总花费')} data={[
            { id: 'model', label: tx('Model calls', '模型调用'), value: 4820 }, { id: 'compute', label: tx('Compute', '计算资源'), value: 2140 }, { id: 'tools', label: tx('Tools & APIs', '工具与 API'), value: 1260 },
            { id: 'storage', label: tx('Storage', '存储'), value: 640 }, { id: 'other', label: tx('Other', '其他'), value: 310 }]} />
        </Card>

        <Card span={6} title={tx('Tasks done per weekday', '每周任务完成数')} sub={tx('Grouped by agent, value labels on', '按智能体分组，显示数值')}>
          <BarChart height={240} valueLabels categories={weekdays} series={[
            { id: 'atlas', label: 'Atlas', data: [24, 31, 28, 35, 22, 9, 6], color: 'indigo' }, { id: 'ledger', label: 'Ledger', data: [14, 18, 22, 17, 25, 4, 3], color: 'emerald' }]} />
        </Card>
        <Card span={6} title={tx('Work by source', '工作来源')} sub={tx('Stacked, horizontal', '堆叠，横向')}>
          <BarChart orientation="horizontal" stacked
            categories={[tx('Engineering', '工程'), tx('Finance', '财务'), tx('Research', '研究'), tx('Support', '客服'), tx('Recruiting', '招聘')]}
            series={[{ id: 'h', label: tx('People', '员工'), data: [42, 28, 19, 33, 24], color: 'indigo' }, { id: 'a', label: tx('Agents', '智能体'), data: [58, 36, 44, 61, 18], color: 'violet' }, { id: 'u', label: tx('Automations', '自动化'), data: [21, 40, 12, 29, 9], color: 'sky' }]} />
        </Card>

        <Card span={6} title={tx('Run success rate', '运行成功率')} sub={tx('Auto-fitted axis, line chart', '自适应坐标轴，折线图')}>
          <LineChart height={220} categories={d14} format={pctFmt} series={[{ id: 's', label: tx('Success', '成功'), data: success, color: 'teal' }]} />
        </Card>
        <Card span={6} title={tx('Service uptime', '服务可用性')} sub={tx('Last 60 days, newest right', '近 60 天，最新在右')}>
          <Tracker items={uptime} />
          <div className={css.statusLine}><span>{tx('60 days ago', '60 天前')}</span><span>99.62% {tx('uptime', '可用')}</span><span>{tx('Today', '今天')}</span></div>
          <div style={{ marginTop: 20 }} className={css.mini}>
            <div className={css.miniBox}><ProgressBar label={tx('Error budget used', '错误预算已用')} value={38} showValue color="emerald" to="teal" /></div>
            <div className={css.miniBox}><ProgressBar label={tx('Release steps', '发布步骤')} value={62} segments={5} showValue color="indigo" to="violet" /></div>
          </div>
        </Card>

        <Card span={6} title={tx('Hiring funnel', '招聘漏斗')} sub={tx('Q4 requisition pipeline', '第四季度岗位流程')}>
          <Funnel height={260} stages={[
            { id: 'a', label: tx('Applied', '投递'), value: 1240 }, { id: 's', label: tx('Screened', '初筛'), value: 620 }, { id: 'i', label: tx('Interview', '面试'), value: 248 }, { id: 'o', label: tx('Offer', '录用'), value: 64 }, { id: 'h', label: tx('Hired', '入职'), value: 41 }]} />
        </Card>
        <Card span={6} title={tx('Probation scorecard', '试用期评分')} sub={tx('Atlas vs team target (1–5)', 'Atlas 与团队目标（1–5 分）')}>
          <RadarChart height={290} max={5} axes={[
            { id: 'q', label: tx('Quality', '质量') }, { id: 's', label: tx('Speed', '速度') }, { id: 'c', label: tx('Collaboration', '协作') }, { id: 'a', label: tx('Autonomy', '自主性') }, { id: 'sf', label: tx('Safety', '安全性') }, { id: 'co', label: tx('Cost', '成本') }]}
            series={[{ id: 'atlas', label: 'Atlas', values: [4.4, 3.8, 4.1, 3.5, 4.7, 3.2], color: 'indigo' }, { id: 'target', label: tx('Target', '目标'), values: [4, 4, 4, 4, 4, 4], color: 'slate', dashed: true }]} />
        </Card>

        <Card span={8} title={tx('Activity', '活跃度')} sub={tx('Agent actions per day, last 26 weeks', '智能体每日动作数，近 26 周')}>
          <Heatmap data={heat} />
        </Card>
        <Card span={4} title={tx('Top projects', '热门项目')} sub={tx('By task volume', '按任务量')}>
          <BarList items={[
            { id: '1', label: tx('Billing migration', '计费迁移'), value: 482 }, { id: '2', label: tx('Mobile onboarding', '移动端引导'), value: 391 }, { id: '3', label: tx('Q4 planning', '第四季度规划'), value: 276 },
            { id: '4', label: tx('Data warehouse', '数据仓库'), value: 214 }, { id: '5', label: tx('Brand refresh', '品牌焕新'), value: 129 }]} onItemClick={() => undefined} />
        </Card>

        <Card span={4} title={tx('Goal progress', '目标进度')} sub={tx('Radial and gauge', '环形与仪表')}>
          <div className={css.pair}>
            <RadialProgress value={72} size={110} caption={tx('Q4 goal', 'Q4 目标')} />
            <Gauge value={86} size={150} from="emerald" to="teal" caption={tx('Health', '健康度')} />
          </div>
        </Card>
        <Card span={4} title={tx('Small sizes', '小尺寸')} sub={tx('Sparklines, 64 and 120 wide', '迷你趋势线，宽 64 与 120')}>
          <div className={css.stack}>
            {[['indigo', cost], ['emerald', done], ['rose', [9, 8, 9, 6, 7, 5, 6, 4]]].map(([c, d]) => (
              <div key={c as string} style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
                <Sparkline data={d as number[]} width={64} height={24} color={c as string} /><Sparkline data={d as number[]} width={120} height={32} color={c as string} bare />
              </div>
            ))}
          </div>
        </Card>
        <Card span={4} title={tx('States', '状态')} sub={tx('Loading and empty', '加载中与空状态')}>
          <div className={css.stack}>
            <BarChart loading height={100} categories={['a']} series={[{ id: 'x', label: 'x', data: [1] }]} />
            <LineChart height={100} categories={[]} series={[]} emptyLabel={tx('No runs in this period', '该时段没有运行记录')} />
          </div>
        </Card>

        <Card span={12} title={tx('Stacked area with legend', '带图例的堆叠面积图')} sub={tx('Click a chip to hide a series', '点击图例切换系列')}>
          <AreaChart stacked height={240} categories={d14} hiddenIds={hiddenSeries} onHiddenChange={setHiddenSeries} legend="top"
            series={[{ id: 'a', label: 'Atlas', data: cost.map((v) => Math.round(v * 0.5)), color: 'indigo' }, { id: 'l', label: 'Ledger', data: cost.map((v) => Math.round(v * 0.3)), color: 'violet' }, { id: 'r', label: 'Relay', data: cost.map((v) => Math.round(v * 0.2)), color: 'sky' }]} />
        </Card>
      </div>
    </div>
  )
}

/** Registrable screen definition (`registerScreen`). `title` is an i18n key in the `system` namespace. */
export const chartsScreen = {
  id: 'system.charts', route: '/system/charts', area: 'system' as const, title: 'system.charts.title', component: Charts,
  meta: {
    flows: [] as string[], package: 'ui-primitives', slot: 'lab#system',
    files: { change: [] as string[], add: ['packages/client/ui-primitives/src/charts/*.{ts,tsx,css}'] }, remotes: [] as string[], status: 'live' as const, i18nNs: 'system',
    notes: 'Data-visualization kit (ui-primitives/charts); not shipped in the product.',
  },
}
