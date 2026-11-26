import type { ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import { formatDayTime, skipKey, tally, type SpaceChatTranslate } from './model.ts'
import type { ChatDeliveryView } from './types.ts'
import css from './SpaceChat.module.css'

/**
 * List what happened to each resident a posted message targeted. A failed delivery says whether the resident may
 * have received the message already, so the member knows whether posting again can duplicate it.
 * @param props - one result per target resident (at least one), the translator, and the dismiss callback.
 * @returns the delivery results, announced as an alert when any delivery failed.
 */
export function DeliveryResults({ deliveries, t, onDismiss }: {
  readonly deliveries: readonly ChatDeliveryView[]
  readonly t: SpaceChatTranslate
  readonly onDismiss: () => void
}): ReactNode {
  const counts = tally(deliveries)
  return (
    <section className={css.deliveries} role={counts.failed > 0 ? 'alert' : 'status'} aria-label={t('delivery.title')}>
      <p className={css.deliverySummary}>{t('delivery.summary', {
        delivered: String(counts.delivered), skipped: String(counts.skipped), failed: String(counts.failed),
      })}</p>
      <ul className={css.deliveryList}>
        {deliveries.map((delivery) => {
          const name = delivery.resident.name
          switch (delivery.status) {
            case 'delivered':
              return <li key={delivery.resident.id}>{t('delivery.delivered', { name, mode: t(`delivery.mode.${delivery.mode}`) })}</li>
            case 'skipped':
              return (
                <li key={delivery.resident.id}>
                  {t('delivery.skipped', {
                    name,
                    reason: delivery.until === undefined
                      ? t(skipKey(delivery.reason))
                      : t('skip.dm-quiet-hours', { time: formatDayTime(delivery.until) }),
                  })}
                  {delivery.detail === undefined ? null : ` ${delivery.detail}`}
                </li>
              )
            case 'failed':
              return (
                <li key={delivery.resident.id} className={css.failedDelivery}>
                  {t('delivery.failed', {
                    name, phase: t(`delivery.phase.${delivery.phase}`), outcome: t(`delivery.outcome.${delivery.outcome}`),
                  })}
                  {` ${delivery.message}`}
                </li>
              )
          }
        })}
      </ul>
      <Button variant="ghost" size="sm" onClick={onDismiss}>{t('delivery.dismiss')}</Button>
    </section>
  )
}
