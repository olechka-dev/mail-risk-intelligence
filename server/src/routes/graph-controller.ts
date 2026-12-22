import { Router } from "express";
import { knowledgeGraphSchema } from "@mail-risk-intelligence/shared";
import type { GraphService } from "../graph/graph-service.js";

export function createGraphController(service: GraphService) {
  const router = Router();
  router.get("/", (_request, response) => {
    try {
      response.set("Cache-Control", "no-store").json(knowledgeGraphSchema.parse(service.getGraph()));
    } catch (error) {
      console.error("Graph request failed.", error);
      response.status(500).json({ error: { code: "internal_error", message: "Could not load the knowledge graph." } });
    }
  });
  return router;
}
