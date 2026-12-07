/**
 * Inbox reminders for Schedule tasks that name participants. Schedule emits `schedule/reminder-delivered` after
 * a delivery is durable; this module posts one `reminder` item to the participants through the Inbox public API.
 * @module @moonweaveai/cantilune-experimental-automations/schedule-reminders
 */

import type { NewInboxItem } from '@moonweaveai/cantilune-experimental-human-inbox/types'
import type { ScheduleReminderDelivery } from '@moonweaveai/cantilune-schedule'

/** Most characters of the item title and body. */
const ITEM_CHARS = 2000

/**
 * Build the Inbox item for one acknowledged Schedule delivery.
 * @param delivery - the delivery Schedule announced.
 * @returns the item to post; its basis names the task and occurrence, so a reviewer can trace the reminder.
 */
export function scheduleReminderItem(delivery: ScheduleReminderDelivery): NewInboxItem {
  return {
    kind: 'reminder',
    to: delivery.reminder.to,
    from: { kind: 'human', principal: delivery.reminder.from },
    title: delivery.title.slice(0, ITEM_CHARS),
    body: delivery.prompt.slice(0, ITEM_CHARS),
    basis: { trigger: `schedule:${delivery.id}:${delivery.scheduledAt}` },
  }
}
