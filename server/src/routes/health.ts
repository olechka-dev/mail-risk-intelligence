import { Router } from "express";
import { healthSchema } from "@mail-risk-intelligence/shared";

export const healthRouter = Router();

healthRouter.get("/health", (_request, response) => {
  response.json(healthSchema.parse({ status: "ok" }));
});
