import type { Express } from "express";
import type { TtsHolder } from "../lib/speech/ttsHolder.js";
import type { OpenaiCatalog } from "../lib/speech/openaiCatalog.js";
import type { AnswerAudioCache } from "../lib/speech/answerAudioCache.js";
import * as auth from "./auth.routes.js";
import * as mobileAccess from "./mobile-access.routes.js";
import * as projects from "./projects.routes.js";
import * as files from "./files.routes.js";
import * as skills from "./skills.routes.js";
import * as git from "./git.routes.js";
import * as prs from "./prs.routes.js";
import * as code from "./code.routes.js";
import * as agents from "./agents.routes.js";
import * as search from "./search.routes.js";
import * as images from "./images.routes.js";
import * as agentSettings from "./agent-settings.routes.js";
import * as terminal from "./terminal.routes.js";
import * as autoSync from "./auto-sync.routes.js";
import * as archive from "./archive.routes.js";
import * as system from "./system.routes.js";
import * as preferences from "./preferences.routes.js";
import * as activityLed from "./activity-led.routes.js";
import * as keepAwake from "./keep-awake.routes.js";
import * as speech from "./speech.routes.js";
import * as scripts from "./scripts.routes.js";
import * as time from "./time.routes.js";
import * as todo from "./todo.routes.js";
import * as push from "./push.routes.js";
import * as phonebox from "./phonebox.routes.js";

/** Boot-time shared objects the factory-made routers are built from. */
export interface ApiRoutesContext {
  ttsHolder: TtsHolder;
  openaiCatalog: OpenaiCatalog;
  openaiBaseUrl: () => string | undefined;
  answerCache: AnswerAudioCache;
  workspaceRoot: string;
  projectsDir: string;
  hostname: string;
}

/**
 * Every API mount behind `authMiddleware`, one prefix file per first path
 * segment after `/api`. Express matches in registration order, so this list
 * is the panel's routing order: keep it as is unless a reorder is the point.
 * Several prefixes share `/api` (preferences, activity-led, scripts); their
 * relative order is part of that contract too.
 */
const PREFIXES = [
  auth,
  mobileAccess,
  projects,
  files,
  skills,
  git,
  prs,
  code,
  agents,
  search,
  images,
  agentSettings,
  terminal,
  autoSync,
  archive,
  system,
  preferences,
  activityLed,
  keepAwake,
  speech,
  scripts,
  time,
  todo,
  push,
  phonebox,
];

export function mountApiRoutes(app: Express, ctx: ApiRoutesContext): void {
  for (const prefix of PREFIXES) prefix.mount(app, ctx);
}
