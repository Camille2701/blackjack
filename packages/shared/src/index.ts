import { z } from 'zod';

/** Placeholder schema to validate the shared package wiring. */
export const PingMessageSchema = z.object({
  type: z.literal('ping'),
  at: z.number(),
});

export type PingMessage = z.infer<typeof PingMessageSchema>;

export { z };
