import type { ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import { formatDayTime, skipKey, type SpaceChatTranslate } from './model.ts'
import type { ChatDeliveryView } from './types.ts'
import css from './SpaceChat.module.css'

/**
 * List the agents a posted message did not reach. A successful delivery shows nothing. A failed one says whether the
 * agent may have received the message already, so the member knows whether posting again can duplicate it.
 * @param props - one result per target agent, the translator, and the dismiss callback.
 * @returns the undelivered results, announced as an alert when any delivery failed, or nothing.
 */
export function DeliveryResults({ deliveries, t, onDismiss }: {
  readonly deliveries: readonly ChatDeliveryView[]
  readonly t: SpaceChatTranslate
  readonly onDismiss: () => void
}): ReactNode {
  const problems = deliveries.filter(delivery => delivery.status !== 'delivered')
  if (problems.length === 0) return null
  return (
    <section className={css.deliveries} role={problems.some(delivery => delivery.status === 'failed') ? 'alert' : 'status'}
      aria-label={t('delivery.title')}>
      <ul className={css.deliveryList}>
        {problems.map((delivery) => {
          const name = delivery.resident.name
          return delivery.status === 'skipped'
            ? (
              <li key={delivery.resident.id}>
                {t('delivery.skipped', {
                  name,
                  reason: delivery.until === undefined
                    ? t(skipKey(delivery.reason))
                    : t('skip.dm-quiet-hours', { time: formatDayTime(delivery.until, t('locale.tag')) }),
                })}
              </li>
            )
            : (
              <li key={delivery.resident.id} className={css.failedDelivery}>
                {t('delivery.failed', { name, outcome: t(`delivery.outcome.${delivery.outcome}`) })}
                {` ${delivery.message}`}
              </li>
            )
        })}
      </ul>
      <Button variant="ghost" size="sm" onClick={onDismiss}>{t('delivery.dismiss')}</Button>
    </section>
  )
}
