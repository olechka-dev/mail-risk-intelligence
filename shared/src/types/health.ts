import type { z } from "zod";
import type { healthSchema } from "../schemas/health.js";

export type Health = z.infer<typeof healthSchema>;
