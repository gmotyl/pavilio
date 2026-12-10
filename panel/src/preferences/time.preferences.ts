/** The `time` preferences: one slice of the registry `declarations.ts` assembles. */

import { bool, json } from "./codecs";
import { definePreference } from "./types";

import type { Period } from "../features/time/periodRange";
import type { ReportDetail, ReportFormat } from "../features/time/reportFormatters";

/** A project's remembered choices on the Time tab's report block. */
export interface TimeReportPrefs {
  period: Period;
  format: ReportFormat;
  detail: ReportDetail;
}

export const timePreferences = {
  // Both share the busy accumulator's `pavilio.time.` prefix and neither is the
  // accumulator: `pavilio.time.<project>` stays raw localStorage, undeclared.
  timeReport: definePreference<TimeReportPrefs>({
    key: "time.report", // was: pavilio.time.report.<project>
    scope: "project",
    default: { period: "this-week", format: "text", detail: "detailed" },
    codec: json<TimeReportPrefs>(),
    portable: true,
  }),
  timeFormResetAutoOnSave: definePreference({
    key: "time.form.resetAutoOnSave", // was: pavilio.time.form.<project>.resetAutoOnSave
    scope: "project",
    default: false,
    codec: bool,
    portable: true,
  }),
};
