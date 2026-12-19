import { z } from "zod";
import { httpProvider } from "../../domain/notifications/provider";

const receipt = z.object({ ok: z.literal(true), result: z.object({ message_id: z.int().positive() }) });

export function telegramProvider(token: string, chatId: string, request = fetch) {
  if (!/^[1-9]\d{0,18}$/.test(chatId) || !/^[\w:-]+$/.test(token)) throw new Error("Invalid Telegram configuration");
  return httpProvider("https://api.telegram.org/bot" + token + "/sendMessage", request, {},
    text => ({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
    data => String(receipt.parse(data).result.message_id));
}
