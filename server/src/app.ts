import express from "express";
import cors from "cors";
import { healthRouter } from "./routes/health.js";

export const app = express();
app.use(cors());
app.use(healthRouter);
