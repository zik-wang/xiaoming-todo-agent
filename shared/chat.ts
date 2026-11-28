import { z } from "zod";

export const attachmentSchema = z.object({
  name: z.string().max(240),
  sections: z
    .array(z.object({ source: z.string().max(1100), text: z.string().max(32000) }))
    .min(1)
    .max(1600),
  warnings: z.array(z.string()).max(30),
});
export type Attachment = z.infer<typeof attachmentSchema>;
const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1),
  attachments: z.array(attachmentSchema).max(4).optional(),
});

export type ChatMessage = z.infer<typeof messageSchema>;

export const chatRequestSchema = z.object({
  messages: z
    .array(messageSchema)
    .min(1)
    .refine((messages) => messages.at(-1)?.role === "user"),
});
