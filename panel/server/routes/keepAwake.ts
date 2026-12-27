// GET /api/keep-awake — whether this panel can hold off its PC's sleep, so that
// Settings offers the switch only where it does something.

import { Router, type Response } from "express";
import type { KeepAwakeResponse } from "../../shared/api/keep-awake.js";
import { detectHostPlatform } from "../lib/host-platform.js";

const keepAwakeRouter = Router();

keepAwakeRouter.get("/", (_req, res: Response<KeepAwakeResponse>) => {
  res.json({ supported: detectHostPlatform() === "wsl" });
});

export default keepAwakeRouter;
