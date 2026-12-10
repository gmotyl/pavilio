import type { Express } from "express";
import type { ApiRoutesContext } from "./index.js";
import speechRouter from "./speech.js";
import { createSpeechEnginesRouter } from "./speechEngines.js";
import { createSpeechVoicesRouter } from "./speechVoices.js";
import { createSpeechUsageRouter } from "./speechUsage.js";
import { createPageCacheRouter } from "./pageCache.js";
import { createAnswerCacheRouter } from "./answerCache.js";

export function mount(app: Express, ctx: ApiRoutesContext): void {
  app.use("/api/speech", speechRouter);
  app.use("/api/speech", createSpeechEnginesRouter({ holder: ctx.ttsHolder, catalog: ctx.openaiCatalog }));
  // The OmniVoice server's voices (list, clone, delete, sample) and the workspace voice copy.
  app.use("/api/speech", createSpeechVoicesRouter({ catalog: ctx.openaiCatalog, baseUrl: ctx.openaiBaseUrl, workspaceRoot: ctx.workspaceRoot, holder: ctx.ttsHolder }));
  app.use("/api/speech", createSpeechUsageRouter({ store: ctx.usageStore }));
  // Page audio cache under ~/.pavilio/speech-cache; parses its own raw PUT bodies.
  app.use("/api/speech/page-cache", createPageCacheRouter());
  // Answer audio under ~/.pavilio/speech-cache/answers, which the page cache's wipe leaves alone.
  app.use("/api/speech/answer-cache", createAnswerCacheRouter({ cache: ctx.answerCache }));
}
