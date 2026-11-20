/** Layout-matching loading skeletons for the org screens: KPI band plus a block (canvas, table or card grid). */
import { BentoGrid, Card, Skeleton } from '../../ds/index.ts'
import css from './org.module.css'

/** KPI band placeholders followed by one tall surface. */
export function BandSkeleton({ label, height = 420, cards = 4 }: { label: string; height?: number; cards?: number }) {
  return (
    <div className={css.skeleton} role="status" aria-busy="true" aria-label={label}>
      <BentoGrid columns={4}>
        {Array.from({ length: cards }, (_, i) => (
          <Card key={i}><Skeleton width="40%" height={12} /><div className={css.skelGap} /><Skeleton width="55%" height={30} radius={8} /><div className={css.skelGap} /><Skeleton height={8} radius={4} /></Card>
        ))}
      </BentoGrid>
      <Card padded={false}><Skeleton height={height} radius={16} /></Card>
    </div>
  )
}
