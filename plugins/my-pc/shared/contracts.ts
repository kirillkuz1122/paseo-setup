import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const PcStatusSchema = z.object({
  /** Мост (ssh mypc) отвечает. */
  online: z.boolean(),
  /** Активен work-локер (флаг ~/.config/claude-bridge/lock/active). */
  locked: z.boolean(),
  /** Секунд с последнего действия Claude на ПК (heartbeat), null — нет данных. */
  heartbeatAge: z.number().nullable(),
  /** Когда проверяли (ms). */
  at: z.number(),
  error: z.string().nullable(),
});
export type PcStatus = z.infer<typeof PcStatusSchema>;

export const statusSub = defineSubscription({
  name: "my-pc.status",
  input: z.object({}),
  event: PcStatusSchema,
});

export const ActionResultSchema = z.object({ ok: z.boolean(), message: z.string() });

export const unlockRpc = defineRpc({
  name: "my-pc.unlock",
  input: z.object({}),
  output: ActionResultSchema,
});

export const lockRpc = defineRpc({
  name: "my-pc.lock",
  input: z.object({}),
  output: ActionResultSchema,
});

export const shotRpc = defineRpc({
  name: "my-pc.screenshot",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), jpegBase64: z.string(), message: z.string() }),
});

export const cameraSub = defineSubscription({
  name: "my-pc.camera",
  input: z.object({}).strict(),
  event: z.discriminatedUnion("type", [
    z.object({ type: z.literal("frame"), jpeg: z.string().min(4).max(524288) }),
    z.object({ type: z.literal("error"), message: z.string() }),
  ]),
});
export type CameraEvent = z.infer<typeof cameraSub.event>;
