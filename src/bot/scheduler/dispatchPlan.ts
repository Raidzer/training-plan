import type { Bot } from "grammy";
import { getPlanEntriesByDate } from "@/server/planEntries";
import { sendPlanPresentation } from "@/bot/messages/planWidget";
import { normalizeDateValue, getZonedDateTime } from "@/bot/utils/dateTime";
import { ensureLinked } from "@/bot/services/telegramAccounts";
import {
  getEnabledSubscriptions,
  markSubscriptionSent,
} from "@/bot/services/telegramSubscriptions";

const DISPATCH_INTERVAL_MS = 30_000;
let dispatchRunning = false;

const dispatchDueSubscriptions = async (bot: Bot) => {
  if (dispatchRunning) {
    return;
  }
  dispatchRunning = true;

  try {
    const subscriptions = await getEnabledSubscriptions();
    if (!subscriptions.length) {
      return;
    }

    const now = new Date();

    for (const subscription of subscriptions) {
      if (!subscription.timezone || !subscription.sendTime) {
        continue;
      }

      let zoned;
      try {
        zoned = getZonedDateTime(now, subscription.timezone);
      } catch (error) {
        console.error("Ошибка парсинга таймзоны", subscription.timezone, error);
        continue;
      }

      if (zoned.time !== subscription.sendTime) {
        continue;
      }

      const lastSent = normalizeDateValue(subscription.lastSentOn);
      if (lastSent === zoned.date) {
        continue;
      }

      const entries = await getPlanEntriesByDate({
        userId: subscription.userId,
        date: zoned.date,
      });
      try {
        const linkedUserId = await ensureLinked(subscription.chatId);
        if (linkedUserId !== subscription.userId) {
          continue;
        }

        const rawApi = bot.api.raw as unknown as
          | {
              sendWidget: (payload: {
                chat_id: number;
                html: string;
                caption: string;
                reply_markup: {
                  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
                };
              }) => Promise<unknown>;
            }
          | undefined;
        const sendWidget = rawApi?.sendWidget
          ? (payload: Parameters<NonNullable<typeof rawApi>["sendWidget"]>[0]) =>
              rawApi.sendWidget(payload)
          : undefined;
        await sendPlanPresentation({
          chatId: subscription.chatId,
          date: zoned.date,
          entries,
          sendTime: subscription.sendTime,
          sendText: (text) => bot.api.sendMessage(subscription.chatId, text),
          sendWidget,
        });
        await markSubscriptionSent({ id: subscription.id, sentOn: zoned.date });
      } catch (error) {
        console.error("Ошибка отправки", subscription.chatId, error);
      }
    }
  } finally {
    dispatchRunning = false;
  }
};

export const startDispatchScheduler = (bot: Bot) => {
  const run = () =>
    dispatchDueSubscriptions(bot).catch((error) => {
      console.error("Ошибка запуска диспетчера рассылки", error);
    });

  run();
  return setInterval(run, DISPATCH_INTERVAL_MS);
};
