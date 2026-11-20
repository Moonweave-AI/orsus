# Chart kit (`src/ds/charts`)

Pure SVG + React, no dependencies. Colours come from `--dsx-cat-*` tokens with fallbacks (`--ch-*` variables in `charts.module.css`, scoped to `.root`). Import from `ds/charts/index.ts`.

## Components

| Component | Key props |
|---|---|
| `AreaChart` | `series: {id,label,data,color?,dashed?}[]`, `categories`, `stacked`, `curve`, `format`, `axisFormat`, `legend`, `hiddenIds/onHiddenChange`, `yMin/yMax`, `tooltipTitle` |
| `LineChart` | same as AreaChart minus `stacked`; value axis auto-fits (`yMin: 'auto'`) |
| `BarChart` | `series`, `categories`, `orientation`, `stacked`, `valueLabels`, `format`, `legend` |
| `BarList` | `items: {id,label,value,hint?,color?,leading?}[]`, `format`, `sort`, `limit`, `onItemClick` |
| `DonutChart` | `data: {id,label,value,color?}[]`, `centerLabel`, `centerValue`, `legend: 'list'|'chips'|false`, `thickness`, `gap` |
| `RadialProgress`, `Gauge` | `value`, `max`, `from`, `to`, `size`, `label`, `caption` |
| `Sparkline` | `data`, `width?` (omit to fill), `height`, `tone` or `color`, `labels` (enables hover tooltip), `bare` |
| `Heatmap` | `data: {date:'YYYY-MM-DD',value}[]`, `endDate`, `weeks`, `color`, `format` |
| `Tracker` | `items: {status:'ok'|'warn'|'down'|'none',label,detail?}[]` |
| `Funnel` | `stages: {id,label,value}[]`, `color` |
| `RadarChart` | `axes`, `series: {id,label,values,dashed?}[]`, `max` |
| `ProgressBar` | `value`, `max`, `color`, `to` (gradient), `segments`, `size`, `label`, `showValue` |
| `Legend`, `ChartTooltip`, `FloatingTooltip`, `ChartShell` | building blocks |

Shared props: `height`, `loading`, `emptyLabel`, `ariaLabel`, `className`, `format: (n) => string`. Defaults use the lab `i18n` formatters. Colours: a categorical name (`indigo`, `violet`, `sky`, `teal`, `emerald`, `amber`, `orange`, `rose`, `fuchsia`, `slate`) or any CSS colour.

Behaviour: crosshair/nearest-point tooltip on hover; the plot is one keyboard stop (arrows, Home, End, Escape) showing the same tooltip; entrance animation (path draw 600ms, bars 400ms) is disabled under `prefers-reduced-motion`; `role="img"` + `aria-label` summary + visually hidden data table + live region.

## Mapping from `domain/client-ui-goals-dashboards/Charts.tsx` and `ds/Stats` Sparkline

| Legacy | New |
|---|---|
| `LineChart({data,labels,unit,prior})` | `LegacyLineChart` (same props), or `LineChart` with `series=[{data},{data: prior, dashed: true}]` |
| `BarChart({data,labels,unit})` | `LegacyBarChart`, or `BarChart` with one series |
| `Donut({data,labels,unit})` | `LegacyDonut`, or `DonutChart` with `data=[{id,label,value}]` |
| `Heatmap({data,unit})` (flat days) | `LegacyHeatmap`, or `Heatmap` with dated items |
| `Sparkline({data,width,height,tone})` (`ds/Stats`) | `Sparkline` (same props; omit `width` to fill) |
| `ProgressBar({value,tone})` | `ProgressBar({value, color})` |

Unit handling: pass `format` (for example `(v) => '$' + v`) instead of `unit`.
