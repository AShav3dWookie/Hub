import { and, eq, lt } from "drizzle-orm";
import {
  HOUR_BEFORE,
  NOTIFICATION_SLOTS,
  TODO_NOTIFICATION_ACTIONS,
  TODO_SLOT,
  appointmentsStartingSoon,
  itemsOccurringOn,
  summariseNotification,
  type NotificationItem,
  type NotificationSlot,
  type NotificationSlotConfig,
} from "@logger/shared";
import type { AppDb } from "../db/client.js";
import { notificationDeliveries } from "../db/schema.js";
import { addDaysISO, localTime } from "../lib/localClock.js";
import type { PushSender } from "../lib/webPush.js";
import { selectImportantDateRows } from "./importantDatesService.js";
import { selectEventRows } from "./upcomingEventsService.js";
import { listSubscriptions, sendToDevices } from "./pushSubscriptionsService.js";
import { todayPick } from "./todoPickService.js";
import { writeLog, writeLogOnce } from "./serverLogService.js";

/** A reminder no device accepts is retried every minute; it is logged once an hour. */
const UNDELIVERED_LOG_MS = 60 * 60 * 1000;

/** What a send came to, in the hub's log (docs/logs.md). */
function logReminder(
  db: AppDb,
  now: Date,
  message: { title: string; body: string },
  accepted: number,
  devices: number,
): void {
  const what = `"${message.title}: ${message.body}"`;
  if (accepted > 0) {
    writeLog(db, { level: "info", source: "notifications", message: `Sent ${what} to ${accepted} of ${devices} device(s)` }, now);
  } else {
    writeLogOnce(
      db,
      { level: "warn", source: "notifications", message: `No device accepted ${what}; retrying each minute` },
      UNDELIVERED_LOG_MS,
      now,
    );
  }
}

/**
 * Reminder notifications for upcoming dates: 9pm the evening before, 9am on the day, and 9am a
 * week before a birthday (`NOTIFICATION_SLOTS` in `@logger/shared`); an hour before a timed
 * appointment (`HOUR_BEFORE`), which then skips the 9am one; and at 8am the day's one thing to
 * do from the to-do list (`TODO_SLOT`).
 *
 * The scheduler has no timetable of its own. Every tick asks "which slots are open right now?",
 * and sends whatever those slots cover that `notification_deliveries` says hasn't been announced.
 * That one rule covers the ordinary send, a restart that missed 9pm, and an item added at 10pm for
 * tomorrow alike, and a slot stops sending when it closes (midday / midnight).
 */

export const DELIVERY_RETENTION_DAYS = 30;

export interface TickOptions {
  timeZone: string;
  send: PushSender;
}

export interface TickResult {
  /** Notifications sent (one per group of slots), not devices reached. */
  notifications: number;
}

export async function runNotificationTick(
  db: AppDb,
  now: Date,
  { timeZone, send }: TickOptions,
): Promise<TickResult> {
  const { dateISO, minutes } = localTime(now, timeZone);

  db.delete(notificationDeliveries)
    .where(lt(notificationDeliveries.firedOn, addDaysISO(dateISO, -DELIVERY_RETENTION_DAYS)))
    .run();

  const open = NOTIFICATION_SLOTS.filter((s) => minutes >= s.startMinute && minutes < s.endMinute);

  // Nobody to tell. Recording nothing means a device that subscribes later in the window still
  // gets this slot's reminder.
  const devices = listSubscriptions(db);
  if (devices.length === 0) return { notifications: 0 };

  const eventRows = selectEventRows(db);
  let notifications = await remindStartingSoon(db, now, dateISO, minutes, eventRows, devices, send);
  notifications += await remindTodo(db, now, dateISO, minutes, devices, send);
  if (open.length === 0) return { notifications };

  const noteRows = selectImportantDateRows(db);

  // Slots opening at the same minute share one notification (9am: Today + In a week).
  const groups = new Map<number, NotificationSlotConfig[]>();
  for (const slot of open) {
    groups.set(slot.startMinute, [...(groups.get(slot.startMinute) ?? []), slot]);
  }

  for (const slots of groups.values()) {
    const pending = slots.map((slot) => ({
      slot,
      items: unannounced(db, slot, dateISO, noteRows, eventRows),
    }));
    const message = summariseNotification(
      pending.map(({ slot, items }) => ({ heading: slot.heading, items })),
    );
    if (!message) continue;

    const endMinute = Math.min(...slots.map((s) => s.endMinute));
    const keys = pending.flatMap(({ slot, items }) => items.map((i) => `${slot.slot}/${i.key}`));
    const accepted = await sendToDevices(
      db,
      devices,
      { ...message, url: "/", tag: `${dateISO}/${keys.join(",")}` },
      // Expire with the slot: a phone that was off all morning shouldn't announce "Today" at 6pm.
      Math.max(60, (endMinute - minutes) * 60),
      send,
    );
    logReminder(db, now, message, accepted, devices.length);
    // Only a notification that reached at least one device counts as announced; otherwise the
    // next tick tries again, until the slot closes.
    if (accepted === 0) continue;

    const sentAt = now.toISOString();
    db.insert(notificationDeliveries)
      .values(
        pending.flatMap(({ slot, items }) =>
          items.map((item) => ({ slot: slot.slot, firedOn: dateISO, itemKey: item.key, sentAt })),
        ),
      )
      .onConflictDoNothing()
      .run();
    notifications++;
  }

  return { notifications };
}

/** Item keys already announced in `slot` under `firedOn`. */
function announced(db: AppDb, slot: NotificationSlot, firedOn: string): Set<string> {
  return new Set(
    db
      .select({ itemKey: notificationDeliveries.itemKey })
      .from(notificationDeliveries)
      .where(and(eq(notificationDeliveries.slot, slot), eq(notificationDeliveries.firedOn, firedOn)))
      .all()
      .map((r) => r.itemKey),
  );
}

function unannounced(
  db: AppDb,
  slot: NotificationSlotConfig,
  dateISO: string,
  noteRows: ReturnType<typeof selectImportantDateRows>,
  eventRows: ReturnType<typeof selectEventRows>,
): NotificationItem[] {
  const done = announced(db, slot.slot, dateISO);
  return itemsOccurringOn(noteRows, eventRows, addDaysISO(dateISO, slot.dayOffset), {
    birthdaysOnly: slot.birthdaysOnly,
    untimedOnly: slot.untimedOnly,
  }).filter((item) => !done.has(item.key));
}

/**
 * The hour-before reminders whose window is open now and that haven't gone out, as one
 * notification. Recorded under the appointment's own date rather than today's, so a window that
 * spans midnight still sends once. Returns the number of notifications sent (0 or 1).
 */
async function remindStartingSoon(
  db: AppDb,
  now: Date,
  dateISO: string,
  minutes: number,
  eventRows: ReturnType<typeof selectEventRows>,
  devices: ReturnType<typeof listSubscriptions>,
  send: PushSender,
): Promise<number> {
  const due = appointmentsStartingSoon(eventRows, dateISO, minutes, addDaysISO(dateISO, 1)).filter(
    ({ dateISO: on, item }) => !announced(db, HOUR_BEFORE.slot, on).has(item.key),
  );
  const message = summariseNotification([{ heading: HOUR_BEFORE.heading, items: due.map((d) => d.item) }]);
  if (!message) return 0;

  const accepted = await sendToDevices(
    db,
    devices,
    { ...message, url: "/", tag: `${HOUR_BEFORE.slot}/${due.map((d) => `${d.dateISO}/${d.item.key}`).join(",")}` },
    // Worth delivering only until the first of them starts.
    Math.max(60, Math.min(...due.map((d) => d.startsIn)) * 60),
    send,
  );
  logReminder(db, now, message, accepted, devices.length);
  if (accepted === 0) return 0;

  const sentAt = now.toISOString();
  db.insert(notificationDeliveries)
    .values(due.map(({ dateISO: on, item }) => ({ slot: HOUR_BEFORE.slot, firedOn: on, itemKey: item.key, sentAt })))
    .onConflictDoNothing()
    .run();
  return 1;
}

/**
 * The morning's one thing to do (`TODO_SLOT`, todoPickService), once a day. Recorded as "a todo
 * went out today" rather than per item, so the rest of the list never follows it. Nothing is sent
 * for an empty list or a day already done, and a send no device accepted is retried — with the
 * same item, since the pick is recorded — until the slot closes. Returns 0 or 1.
 */
async function remindTodo(
  db: AppDb,
  now: Date,
  dateISO: string,
  minutes: number,
  devices: ReturnType<typeof listSubscriptions>,
  send: PushSender,
): Promise<number> {
  if (minutes < TODO_SLOT.startMinute || minutes >= TODO_SLOT.endMinute) return 0;
  if (announced(db, TODO_SLOT.slot, dateISO).size > 0) return 0;
  const { item } = todayPick(db, dateISO);
  if (!item) return 0;

  const message = { title: TODO_SLOT.heading, body: item.text };
  const accepted = await sendToDevices(
    db,
    devices,
    { ...message, url: "/todo", tag: `${TODO_SLOT.slot}/${dateISO}`, actions: TODO_NOTIFICATION_ACTIONS, todoItemId: item.id },
    Math.max(60, (TODO_SLOT.endMinute - minutes) * 60),
    send,
  );
  logReminder(db, now, message, accepted, devices.length);
  if (accepted === 0) return 0;

  db.insert(notificationDeliveries)
    .values({ slot: TODO_SLOT.slot, firedOn: dateISO, itemKey: `listItem:${item.id}`, sentAt: now.toISOString() })
    .onConflictDoNothing()
    .run();
  return 1;
}

export const TICK_INTERVAL_MS = 60_000;

/**
 * Tick now (catching up on anything a restart missed) and then once a minute. Called from the
 * entrypoint only — never from `createApp` — so tests never start a timer. Ticks never overlap:
 * a slow push service just delays the next one.
 */
export function startNotificationScheduler(db: AppDb, options: TickOptions): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    runNotificationTick(db, new Date(), options)
      .catch((err: unknown) => {
        writeLogOnce(
          db,
          {
            level: "error",
            source: "notifications",
            message: `Reminder tick failed: ${(err as Error)?.message ?? String(err)}`,
            data: { stack: (err as Error)?.stack ?? null },
          },
          UNDELIVERED_LOG_MS,
        );
      })
      .finally(() => {
        running = false;
      });
  };

  tick();
  const timer = setInterval(tick, TICK_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
