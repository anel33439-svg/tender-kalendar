import { z } from "zod";
import { httpProvider } from "../../domain/notifications/provider";

const receipt = z.object({ message: z.object({ body: z.object({ mid: z.string().regex(/^[\w.:-]{1,256}$/) }) }) });

export function maxProvider(token: string, chatId: string, request = fetch) {
  if (!/^-?[1-9]\d{0,18}$/.test(chatId)) throw new Error("Invalid MAX configuration");
  return httpProvider("https://platform-api2.max.ru/messages?chat_id=" + chatId, request, { Authorization: token },
    text => ({ text }), data => receipt.parse(data).message.body.mid);
}
