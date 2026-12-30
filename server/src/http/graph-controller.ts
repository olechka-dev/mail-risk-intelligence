import { Router } from "express";
import { knowledgeGraphSchema } from "@mail-risk-intelligence/shared";
import type { GraphService } from "../graph/graph-service.js";

export function createGraphController(service: GraphService) {
  const router = Router();
  router.get("/", (_request, response) => {
    response.locals.stage = "graph.build";
    response.set("Cache-Control", "no-store").json(knowledgeGraphSchema.parse(service.getGraph()));
  });
  return router;
}
