import { z } from "zod";

// A single non-personal flag survives a change of desktop loopback port.
export const START_COOKIE = "of_start";
export const TODAY_PATH = "/pulse/today";

export const todayPreview = z.object({
  day: z.iso.date(),
  next: z.object({ title: z.string(), arrivedToday: z.boolean() }).nullable(),
  dailyTitle: z.string().nullable(),
});
