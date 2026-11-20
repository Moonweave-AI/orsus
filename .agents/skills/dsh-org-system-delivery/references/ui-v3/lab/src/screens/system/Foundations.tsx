/** Foundations: every v3 token rendered live (colour with contrast, type, radii, elevation, motion, icons, density). */
import { useState, type CSSProperties } from 'react'
import { Button, Segmented, ShortcutKeys, Switch, iconCatalog, Avatar, ProgressBar, SkeletonRows, Field, TextInput, StatusChip } from '../../ds/index.ts'
import { ContrastProbe, Demo, Section, useTx, useThemeEpoch } from './demo.tsx'
import { PreviewControls } from './PreviewControls.tsx'
import css from './system.module.css'

const sw = (token: string) => ({ '--sw': `var(${token})` }) as CSSProperties

/** Surface and border swatches. */
const surfaces = [
  ['canvas', '--dsw-alias-bg-base'], ['surface', '--dsw-alias-bg-layer-1'], ['sunken', '--dsw-alias-bg-module-platform'], ['elevated', '--dsw-alias-bg-layer-3'],
  ['hover', '--dsw-alias-interactive-bg-hover'], ['selected', '--dsw-alias-interactive-bg-selected'], ['pressed', '--dsw-alias-interactive-bg-active'],
  ['hairline', '--dsw-alias-border-l2'], ['strong', '--dsw-alias-border-l4'], ['scrim', '--dsw-alias-bg-mask-1'],
] as const

/** Text pairs: [label, fg token, bg token, minimum ratio, page token under translucent backgrounds]. */
const textPairs = [
  ['text 1', '--dsw-alias-label-primary', '--dsw-alias-bg-layer-1', 4.5],
  ['text 2', '--dsw-alias-label-secondary', '--dsw-alias-bg-layer-1', 4.5],
  ['text 3', '--dsw-alias-label-tertiary', '--dsw-alias-bg-layer-1', 4.5],
  ['text 3 on canvas', '--dsw-alias-label-tertiary', '--dsw-alias-bg-base', 4.5],
  ['text 3 on sunken', '--dsw-alias-label-tertiary', '--dsw-alias-bg-module-platform', 4.5],
  ['accent text', '--dsw-alias-accent-text', '--dsw-alias-bg-layer-1', 4.5],
  ['accent on soft', '--dsw-alias-accent-text', '--dsw-alias-accent-soft', 4.5],
  ['agent', '--dsw-alias-agent', '--dsw-alias-bg-layer-1', 4.5],
  ['agent on soft', '--dsw-alias-agent', '--dsw-alias-agent-soft', 4.5],
  ['success', '--dsw-alias-state-success-primary', '--dsw-alias-bg-layer-1', 4.5],
  ['success on soft', '--dsw-alias-state-success-primary', '--dsw-alias-state-success-tertiary', 4.5],
  ['warning', '--dsw-alias-state-warn-label', '--dsw-alias-bg-layer-1', 4.5],
  ['warning on soft', '--dsw-alias-state-warn-label', '--dsw-alias-state-warn-tertiary', 4.5],
  ['danger', '--dsw-alias-state-error-primary', '--dsw-alias-bg-layer-1', 4.5],
  ['danger on soft', '--dsw-alias-state-error-primary', '--dsw-alias-state-error-tertiary', 4.5],
  ['info', '--dsw-alias-state-info-primary', '--dsw-alias-bg-layer-1', 4.5],
  ['info on soft', '--dsw-alias-state-info-primary', '--dsw-alias-state-info-tertiary', 4.5],
  ['on accent fill', '#ffffff', '--dsw-alias-accent-fill', 4.5],
  ['on ink button', '--dsw-alias-label-primary-foreground', '--dsw-alias-button-primary-fill', 4.5],
  ['control outline (UI)', '--dsw-alias-control-outline', '--dsw-alias-bg-layer-1', 3],
  ['warning dot (UI)', '--dsw-alias-state-warn-primary', '--dsw-alias-bg-layer-1', 3],
  ['agent ring (UI)', '--dsw-alias-agent-ring', '--dsw-alias-bg-layer-1', 3],
  ['idle dot (UI)', '--dsw-alias-state-idle-primary', '--dsw-alias-bg-layer-1', 3],
  ['focus ring (UI)', '--dsx-ring', '--dsw-alias-bg-layer-1', 3],
] as const

const statusSwatches = [
  ['agent', '--dsw-alias-agent', '--dsw-alias-agent-soft'], ['success', '--dsw-alias-state-success-primary', '--dsw-alias-state-success-tertiary'],
  ['warning', '--dsw-alias-state-warn-label', '--dsw-alias-state-warn-tertiary'], ['danger', '--dsw-alias-state-error-primary', '--dsw-alias-state-error-tertiary'],
  ['info', '--dsw-alias-state-info-primary', '--dsw-alias-state-info-tertiary'], ['accent', '--dsw-alias-accent-text', '--dsw-alias-accent-soft'],
] as const

const typeRoles = [
  ['title', '--dsx-type-title', 'Page title 24/32 · 600', 'Cantilune workspace', 'Cantilune 工作台', '24/32'],
  ['section', '--dsx-type-section', 'Section 16/24 · 600', 'Residents and headcount', '常驻成员与编制', '16/24'],
  ['card', '--dsx-type-card', 'Card and dialog title 15/22 · 600', 'New requisition', '新建需求单', '15/22'],
  ['body', '--dsx-type-body', 'Reading body 14/22 (CJK 14/24) · 400', 'The agent continues to the next step once you approve.', '智能体会在你批准之后继续执行下一步。', '14/22'],
  ['ui', '--dsx-type-ui', 'UI default 13/20 · 500', 'Open project', '打开项目', '13/20'],
  ['ui-regular', '--dsx-type-ui-regular', 'UI text 13/20 · 400', 'Last edited 3 minutes ago', '上次更新于 3 分钟前', '13/20'],
  ['meta', '--dsx-type-meta', 'Meta 12/16 · 400', 'Updated 3 minutes ago', '更新于 3 分钟前', '12/16'],
  ['micro', '--dsx-type-micro', 'Micro 11/14 · 500 (Latin badges; CJK 12)', 'RUNNING', '运行中', '11/14'],
  ['kpi', '--dsx-type-kpi', 'KPI 28/32 · 600 tabular', '1,284.50', '1,284.50', '28/32'],
] as const

const radii = [['xs', 4, 'kbd, chips'], ['sm', 6, 'badges, agent avatar'], ['md', 8, 'buttons, inputs, nav rows'], ['lg', 12, 'cards, popovers, toasts'], ['xl', 16, 'dialogs, composer, panel']] as const

const durations = [['instant', 120], ['quick', 160], ['std', 220], ['calm', 320], ['slow', 420]] as const
const eases = [['out', '--dsx-ease-out'], ['standard', '--dsx-ease-standard'], ['pop', '--dsx-ease-pop']] as const

/** The Foundations screen body. */
export function Foundations() {
  const tx = useTx()
  useThemeEpoch()
  const [rise, setRise] = useState(0)
  const [glide, setGlide] = useState('a')
  const [fold, setFold] = useState(true)
  const [pop, setPop] = useState(0)
  const [ease, setEase] = useState(0)
  const [dur, setDur] = useState<number>(220)
  const [play, setPlay] = useState(false)
  return (
    <div className={css.page}>
      <header className={css.pageHead}>
        <h1 className={css.pageTitle}>{tx('Foundations', '设计基础')}</h1>
        <p className={css.pageLead}>{tx('Paper & Ink. Every value below is read live from the token sheet in the active theme, accent and density.', '纸与墨。以下每个值都从当前主题、强调色与密度的令牌表实时读取。')}</p>
        <PreviewControls />
      </header>
      <nav className={css.toc} aria-label={tx('On this page', '本页内容')}>
        {[['color', tx('Color', '颜色')], ['type', tx('Type', '字体')], ['radii', tx('Radii', '圆角')], ['elevation', tx('Elevation', '层级')], ['motion', tx('Motion', '动效')], ['icons', tx('Icons', '图标')], ['density', tx('Density', '密度')]].map(([id, label]) => <a key={id} href={`#${id}`} className={css.tocLink} onClick={e => { e.preventDefault(); document.getElementById(id as string)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>{label}</a>)}
      </nav>

      <Section id="color" title={tx('Color', '颜色')} note={tx('Neutrals are warm-gray paper; hover, selected and pressed are ink overlays. Ratios are WCAG 2 computed from the rendered colours.', '中性色为暖灰纸色；悬停、选中、按下均为墨色叠层。对比度为按实际渲染颜色计算的 WCAG 2 比值。')}>
        <h3 className={css.sub}>{tx('Surfaces and lines', '表面与线条')}</h3>
        <div className={css.swatches}>
          {surfaces.map(([name, token]) => (
            <div className={css.swatch} key={name}>
              <span className={css.chipBox} style={sw(token)} />
              <span className={css.swName}>{name}</span>
              <code className={css.swToken}>{token}</code>
            </div>
          ))}
        </div>
        <h3 className={css.sub}>{tx('Status and identity', '状态与身份')}</h3>
        <div className={css.statusRow}>
          {statusSwatches.map(([name, fg, bg]) => (
            <div className={css.statusSw} key={name} style={{ '--fg': `var(${fg})`, '--bg': `var(${bg})` } as CSSProperties}>
              <span className={css.statusDot} /><span>{name}</span>
            </div>
          ))}
        </div>
        <h3 className={css.sub}>{tx('Contrast', '对比度')}</h3>
        <div className={css.contrastGrid}>
          {textPairs.map(([label, fg, bg, min]) => (
            <div className={css.contrastRow} key={label}>
              <span className={css.sample} style={{ '--fg': fg.startsWith('--') ? `var(${fg})` : fg, '--bg': `var(${bg})` } as CSSProperties}>Aa 字</span>
              <span className={css.contrastLabel}>{label}</span>
              <ContrastProbe fg={fg.startsWith('--') ? `var(${fg})` : fg} bg={`var(${bg})`} min={min} />
            </div>
          ))}
        </div>
      </Section>

      <Section id="type" title={tx('Type', '字体')} note={tx('Inter with PingFang SC / Noto Sans SC fallbacks. cv11 + ss03; tabular figures wherever numbers align or update. CJK never uses negative tracking or italics.', 'Inter 搭配苹方 / 思源黑体回退。启用 cv11 与 ss03；数字对齐或更新处使用等宽数字。中文不使用负字距或斜体。')}>
        <div className={css.typeTable}>
          {typeRoles.map(([name, token, spec, en, zh, size]) => (
            <div className={css.typeRow} key={name}>
              <div className={css.typeMeta}><code>{name}</code><span>{spec}</span><span className={css.typeSize}>{size}</span></div>
              <div className={css.typeSample} style={{ '--role': `var(${token})`, '--track': name === 'title' ? 'var(--dsx-track-title)' : name === 'section' ? 'var(--dsx-track-section)' : name === 'kpi' ? 'var(--dsx-track-kpi)' : '0' } as CSSProperties}>
                <span>{en}</span><span lang="zh-CN">{zh}</span>
              </div>
            </div>
          ))}
        </div>
        <h3 className={css.sub}>{tx('Numbers', '数字')}</h3>
        <div className={css.numbers}>
          <div><div className={css.numLabel}>{tx('proportional', '比例数字')}</div><div className={css.numProp}>1,111 · 8,888 · 12:34</div></div>
          <div><div className={css.numLabel}>{tx('tabular (aligned columns)', '等宽数字（列对齐）')}</div><div className={css.numTab}>1,111<br />8,888<br />12:34</div></div>
          <div><div className={css.numLabel}>{tx('mono ids and costs', '等宽 ID 与费用')}</div><code className={css.mono}>run_7f3a91 · $0.0421</code></div>
        </div>
      </Section>

      <Section id="radii" title={tx('Radii', '圆角')} note={tx('Concentric: inner radius equals outer minus inset. Superellipse corner-shape is kept where supported.', '同心规则：内圆角 = 外圆角 − 内边距。支持时保留超椭圆圆角。')}>
        <div className={css.radii}>
          {radii.map(([name, px, use]) => (
            <div className={css.radiusCell} key={name}>
              <span className={css.radiusBox} style={{ '--r': `var(--dsw-radius-${name})` } as CSSProperties} />
              <span className={css.swName}>{name} · {px}</span><span className={css.swToken}>{use}</span>
            </div>
          ))}
          <div className={css.radiusCell}>
            <span className={css.concentric}><span className={css.concentricInner} /></span>
            <span className={css.swName}>16 → 8</span><span className={css.swToken}>{tx('tray 16, inset 8', '托盘 16，内边距 8')}</span>
          </div>
        </div>
      </Section>

      <Section id="elevation" title={tx('Elevation', '层级')} note={tx('Shadows only on floating layers. A hairline rides inside the shadow so the edge never shifts layout.', '阴影仅用于浮层。描边画在阴影内，不影响布局。')}>
        <div className={css.elev}>
          {([['L0', tx('canvas', '画布'), 'none'], ['L1', tx('surface + hairline', '表面 + 发丝线'), 'var(--dsw-elevation-stroke)'], ['L2', tx('raised card', '悬浮卡片'), 'var(--dsw-elevation-panel)'], ['L3', tx('popover / menu', '弹层 / 菜单'), 'var(--dsw-elevation-prominent)'], ['L4', tx('dialog', '对话框'), 'var(--dsx-elevation-dialog)']] as const).map(([lv, name, shadow], i) => (
            <div className={css.elevCell} key={lv}>
              <div className={css.elevBox} style={{ '--shadow': shadow, '--fill': i === 0 ? 'var(--dsw-alias-bg-base)' : i >= 3 ? 'var(--dsw-alias-bg-layer-3)' : 'var(--dsw-alias-bg-layer-1)' } as CSSProperties}>{lv}</div>
              <span className={css.swName}>{name}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section id="motion" title={tx('Motion', '动效')} note={tx('Rise, glide, fold, pop. Exits take 65% of the enter time. Reduced motion collapses every duration to 80ms.', '上浮、滑移、折叠、弹出。退出时长为进入的 65%。减弱动效时所有时长缩短为 80ms。')}>
        <div className={css.motionTables}>
          <div className={css.tokenTable}>
            {durations.map(([n, ms]) => <div key={n}><code>--dsx-dur-{n}</code><span>{ms}ms</span></div>)}
            {eases.map(([n, v]) => <div key={n}><code>--dsx-ease-{n}</code><span className={css.swToken}>{getComputedStyle(document.body).getPropertyValue(v).trim() || '—'}</span></div>)}
          </div>
          <div className={css.easeBench}>
            <div className={css.benchControls}>
              <Segmented label={tx('Easing', '缓动')} options={eases.map(([n], i) => ({ value: String(i), label: n }))} value={String(ease)} onChange={v => { setEase(Number(v)) }} />
              <Segmented label={tx('Duration', '时长')} options={durations.map(([n, ms]) => ({ value: String(ms), label: `${ms}` }))} value={String(dur)} onChange={v => { setDur(Number(v)) }} />
              <Button size="sm" variant="secondary" onClick={() => { setPlay(p => !p) }}>{tx('Play', '播放')}</Button>
            </div>
            <div className={css.track}><span className={css.runner} data-play={play || undefined} style={{ '--dur': `${dur}ms`, '--ease': `var(${eases[ease]?.[1] ?? '--dsx-ease-out'})` } as CSSProperties} /></div>
          </div>
        </div>
        <div className={css.motionDemos}>
          <Demo label={tx('Rise · 4px + fade · 220', '上浮 · 4px + 淡入 · 220')}>
            <Button size="sm" variant="secondary" onClick={() => { setRise(n => n + 1) }}>{tx('Replay', '重播')}</Button>
            <div key={rise} className={css.riseCard}>{tx('A card rises in', '卡片上浮进入')}</div>
          </Demo>
          <Demo label={tx('Glide · shared highlight · 220', '滑移 · 共用高亮 · 220')}>
            <Segmented label={tx('Glide', '滑移')} options={[{ value: 'a', label: tx('List', '列表') }, { value: 'b', label: tx('Board', '看板') }, { value: 'c', label: tx('Timeline', '时间线') }]} value={glide} onChange={setGlide} />
          </Demo>
          <Demo label={tx('Fold · grid rows 0fr→1fr · 320 / 220', '折叠 · 320 / 220')}>
            <Button size="sm" variant="secondary" onClick={() => { setFold(f => !f) }}>{fold ? tx('Collapse', '收起') : tx('Expand', '展开')}</Button>
            <div className={css.fold} data-open={fold || undefined}><div className={css.foldInner}>{tx('Tool call details fold with grid-template-rows, so height animates without measuring.', '工具调用详情通过 grid-template-rows 折叠，无需测量即可过渡高度。')}</div></div>
          </Demo>
          <Demo label={tx('Pop · 0.86→1 · 200 · pop ease', '弹出 · 0.86→1 · 200')}>
            <Button size="sm" variant="secondary" onClick={() => { setPop(n => n + 1) }}>{tx('Replay', '重播')}</Button>
            <span key={pop} className={css.popDot}><Avatar kind="agent" name="Ada" size={32} /></span>
          </Demo>
          <Demo label={tx('Sheen · 1.4s (running, skeleton)', '流光 · 1.4s')}>
            <StatusChip status="running" label={tx('Running', '运行中')} />
            <div className={css.sheenBox}><SkeletonRows rows={2} /></div>
          </Demo>
        </div>
      </Section>

      <Section id="icons" title={tx('Icons', '图标')} note={tx('One outline set at 1.5px stroke, 16px in controls, 14 in dense rows, 20 in empty states. Real product icons are re-exported; missing ones are drawn in the same style.', '统一 1.5px 线性图标：控件内 16px，密集行 14px，空状态 20px。复用产品原有图标，缺失的按同样风格补绘。')}>
        <div className={css.iconGrid}>
          {iconCatalog.map(([name, Icon]) => <div className={css.iconCell} key={name}><Icon size={20} /><span>{name}</span></div>)}
        </div>
        <div className={css.iconSizes}>
          {[14, 16, 20, 24].map(size => { const Icon = iconCatalog[0]?.[1]; return Icon === undefined ? null : <span key={size} className={css.iconSize}><Icon size={size} /><span>{size}px</span></span> })}
        </div>
      </Section>

      <Section id="density" title={tx('Density', '密度')} note={tx('compact · default · comfortable change control, row and spacing steps together. The app switches this on <html data-density>.', '紧凑 · 默认 · 宽松会同时调整控件、行高与间距。应用通过 <html data-density> 切换。')}>
        <div className={css.densityGrid}>
          {(['compact', 'default', 'comfortable'] as const).map(d => (
            <div className={css.densityCol} key={d} data-density-scope={d === 'default' ? undefined : d}>
              <div className={css.demoLabel}>{d === 'compact' ? tx('Compact · 24', '紧凑 · 24') : d === 'default' ? tx('Default · 28', '默认 · 28') : tx('Comfortable · 32', '宽松 · 32')}</div>
              <div className={css.densityStack}>
                <div className={css.row}><Button size="sm" variant="secondary">sm</Button><Button size="md" variant="secondary">md</Button><Button size="lg" variant="primary">lg</Button></div>
                <Field label={tx('Name', '名称')}><TextInput placeholder={tx('Input 32', '输入框 32')} /></Field>
                <Switch label={tx('Switch', '开关')} checked onChange={() => undefined} />
                <div className={css.densityRows}>{[0, 1, 2].map(i => <div className={css.densityRow} key={i}>{tx('List row', '列表行')} {i + 1}<span>{tx('row', '行')}</span></div>)}</div>
                <ProgressBar value={64} />
              </div>
            </div>
          ))}
        </div>
        <p className={css.pageLead}><ShortcutKeys keys={['⌘', 'K']} /> {tx('Touch devices use 40px targets and 16px inputs.', '触屏设备使用 40px 点击区与 16px 输入框。')}</p>
      </Section>
    </div>
  )
}

const screenFiles = {
  change: ['packages/client/ui-theme/src/styles/design-platform.css', 'packages/client/ui-theme/src/styles/base.css', 'packages/client/ui-theme/src/styles/gradient-shadow-text.css', 'packages/client/ui-primitives/src/*.module.css'],
  add: ['packages/client/ui-theme/src/styles/fonts.css', 'packages/client/ui-primitives/src/{Avatar,StatusChip,EmptyState,Skeleton,Notice,DataTable,Stats,Overlay,Field,Combobox,Layout,Tabs,Controls,Flow}.tsx'],
}

/** Registrable screen definition (`registerScreen`). `title` is an i18n key in the `system` namespace. */
export const foundationsScreen = {
  id: 'system.foundations', route: '/system/foundations', area: 'system' as const, title: 'system.foundations.title', component: Foundations,
  meta: { flows: [] as string[], package: 'ui-theme', slot: 'lab#system', files: screenFiles, remotes: [] as string[], status: 'live' as const, i18nNs: 'system', notes: 'Design-system reference; not shipped in the product.' },
}
