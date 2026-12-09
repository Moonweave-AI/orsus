/**
 * Memory Settings Dialog (`MemorySettingsDialog.tsx`).
 * Houses low-frequency Graph Appearance, Advanced Physics parameters, and the
 * 100 / 1,000 / 10,000 node scale benchmark selector — keeping the canvas UI spotless.
 */
import { Dialog } from '../../../ds/index.ts'
import { useT } from '../../../i18n/index.ts'
import { LucideIcon } from '../design/icons.tsx'
import type { DatasetScale } from '../state/memoryStore.ts'
import { graphStore, useGraphStore } from '../state/graphStore.ts'
import { selectionStore, useSelectionStore } from '../state/selectionStore.ts'
import css from './workspace.module.css'

const SCALES: readonly { value: DatasetScale; key: string }[] = [
  { value: 'workspace', key: 'memory.settings.scale.workspace' },
  { value: 100, key: 'memory.settings.scale.100' },
  { value: 1000, key: 'memory.settings.scale.1000' },
  { value: 10000, key: 'memory.settings.scale.10000' },
]

export function MemorySettingsDialog() {
  const t = useT()
  const open = useSelectionStore((s) => s.settingsOpen)
  const scale = useSelectionStore((s) => s.datasetScale)
  const appearance = useGraphStore((s) => s.appearance)
  const physics = useGraphStore((s) => s.physics)

  const close = (): void => { selectionStore.setSettingsOpen(false) }

  return (
    <Dialog open={open} onClose={close} title={t('memory.settings.title')} size="md">
      <div data-memory-workspace="" className={css.formStack}>
        {/* Graph Appearance */}
        <section className={css.fieldCol}>
          <span className={css.inspSectionTitle}>{t('memory.settings.appearance')}</span>

          <div className={css.fieldRow}>
            <span className={css.fieldTitle}>{t('memory.settings.colorMode')}</span>
            <div className={css.segRow}>
              <button
                type="button"
                className={css.segBtn}
                data-active={appearance.colorMode === 'community' || undefined}
                onClick={() => { graphStore.setAppearance({ colorMode: 'community' }) }}
              >
                {t('memory.settings.colorCommunity')}
              </button>
              <button
                type="button"
                className={css.segBtn}
                data-active={appearance.colorMode === 'neutral' || undefined}
                onClick={() => { graphStore.setAppearance({ colorMode: 'neutral' }) }}
              >
                {t('memory.settings.colorNeutral')}
              </button>
            </div>
          </div>

          <div className={css.fieldRow}>
            <span className={css.fieldTitle}>{t('memory.settings.nodeScale')}</span>
            <div className={css.segRow}>
              <button
                type="button"
                className={css.segBtn}
                data-active={appearance.nodeScale === 'degree' || undefined}
                onClick={() => { graphStore.setAppearance({ nodeScale: 'degree' }) }}
              >
                {t('memory.settings.scaleDegree')}
              </button>
              <button
                type="button"
                className={css.segBtn}
                data-active={appearance.nodeScale === 'uniform' || undefined}
                onClick={() => { graphStore.setAppearance({ nodeScale: 'uniform' }) }}
              >
                {t('memory.settings.scaleUniform')}
              </button>
            </div>
          </div>

          <div className={css.fieldRow}>
            <label className={css.fieldTitle} htmlFor="mem-edge-op">{t('memory.settings.edgeOpacity')}</label>
            <input
              id="mem-edge-op"
              type="range"
              className={css.rangeInput}
              min={0.2}
              max={1}
              step={0.05}
              value={appearance.edgeOpacity}
              onChange={(e) => { graphStore.setAppearance({ edgeOpacity: Number(e.target.value) }) }}
            />
          </div>
        </section>

        {/* Advanced Physics */}
        <section className={css.inspSection}>
          <div className={css.fieldRow}>
            <span className={css.inspSectionTitle}>{t('memory.settings.physics')}</span>
            <button
              type="button"
              className={css.actionBtn}
              onClick={() => { graphStore.reheatLayout() }}
            >
              <LucideIcon name="refresh-cw" size={13} />
              <span>{t('memory.settings.reheat')}</span>
            </button>
          </div>

          <div className={css.fieldRow}>
            <label className={css.fieldTitle} htmlFor="mem-phys-rep">{t('memory.settings.repulsion')}</label>
            <input
              id="mem-phys-rep"
              type="range"
              className={css.rangeInput}
              min={0.5}
              max={2.2}
              step={0.1}
              value={physics.repulsion}
              onChange={(e) => { graphStore.setPhysics({ repulsion: Number(e.target.value) }) }}
            />
          </div>

          <div className={css.fieldRow}>
            <label className={css.fieldTitle} htmlFor="mem-phys-dist">{t('memory.settings.linkDistance')}</label>
            <input
              id="mem-phys-dist"
              type="range"
              className={css.rangeInput}
              min={0.6}
              max={2.0}
              step={0.1}
              value={physics.linkDistance}
              onChange={(e) => { graphStore.setPhysics({ linkDistance: Number(e.target.value) }) }}
            />
          </div>

          <div className={css.fieldRow}>
            <label className={css.fieldTitle} htmlFor="mem-phys-col">{t('memory.settings.collisionGap')}</label>
            <input
              id="mem-phys-col"
              type="range"
              className={css.rangeInput}
              min={0.6}
              max={2.2}
              step={0.1}
              value={physics.collisionGap}
              onChange={(e) => { graphStore.setPhysics({ collisionGap: Number(e.target.value) }) }}
            />
          </div>
        </section>

        {/* Dataset Scale Benchmark */}
        <section className={css.inspSection}>
          <span className={css.inspSectionTitle}>{t('memory.settings.dataset')}</span>
          <p className={css.fieldHint}>{t('memory.settings.datasetHint')}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {SCALES.map((opt) => (
              <button
                key={String(opt.value)}
                type="button"
                className={scale === opt.value ? `${css.actionBtn} ${css.actionBtnAccent}` : css.actionBtn}
                onClick={() => {
                  graphStore.returnToGlobal()
                  graphStore.resetCameras()
                  selectionStore.setDatasetScale(opt.value)
                }}
              >
                {t(opt.key)}
              </button>
            ))}
          </div>
        </section>
      </div>
    </Dialog>
  )
}
