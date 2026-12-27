import { randomUUID } from "node:crypto";
import { localISODate } from "../dateLocal.js";
import type { TodoComment, TodoTask } from "../../../shared/api/todo.js";
import { taskUrl } from "./convention.js";

/**
 * The todo provider seam and its Todoist implementation (REST API v1).
 * The key is sent only in the Authorization header and never appears in a
 * thrown message.
 */

const BASE = "https://api.todoist.com/api/v1";

/** Todoist rejected the key (401). */
export class TodoAuthError extends Error {}

export type { TodoComment, TodoTask } from "../../../shared/api/todo.js";

export interface TodoProvider {
  /** The id of the project with this exact name, or null when there is none. Creates nothing. */
  findProject(name: string): Promise<string | null>;
  /** The id of the project with this exact name, created when missing. */
  ensureProject(name: string): Promise<string>;
  /** The id of the section with this exact name, created when missing. */
  ensureSection(projectId: string, name: string): Promise<string>;
  listSections(projectId: string): Promise<{ id: string; name: string }[]>;
  /** Open tasks of these sections, raw titles, in Todoist order (section by section). */
  listTasks(projectId: string, sectionIds: string[]): Promise<RawTodoTask[]>;
  closeTask(id: string): Promise<void>;
  /**
   * The task's comments. Authors are resolved to names from the current user and,
   * given the task's project id, the project's collaborators; an unknown author is omitted.
   */
  listComments(taskId: string, projectId?: string): Promise<TodoComment[]>;
  /**
   * Reschedules a task to `day` (`YYYY-MM-DD`, local), keeping its time of day, zone and
   * recurrence; `null` removes the date (and with it any recurrence — callers confirm that
   * first and say so with `dropRecurrence`).
   */
  setDue(id: string, day: string | null, opts: { dropRecurrence: boolean }): Promise<void>;
  /**
   * Adds (`on`) or removes `label` on a task, keeping its other labels; a label already in the
   * wanted state sends no update. Adding creates the personal label first when it is missing.
   */
  setLabel(id: string, label: string, on: boolean): Promise<void>;
  /** Replaces the task's title (Todoist `content`). */
  renameTask(id: string, title: string): Promise<void>;
}

/** A task as Todoist lists it: the route decides its scope. */
export type RawTodoTask = Omit<TodoTask, "scope">;

export { IN_PROGRESS_LABEL } from "../../../shared/api/todo-labels.js";

interface Named {
  id: string;
  name: string;
}

interface ApiTask {
  id: string;
  content: string;
  description?: string;
  priority?: number;
  due?: {
    date: string;
    string?: string;
    is_recurring?: boolean;
    timezone?: string | null;
    lang?: string | null;
  } | null;
  section_id?: string | null;
  labels?: string[];
}

/** A comment as the sync API lists it under `notes`. */
interface ApiNote {
  item_id?: string;
  is_deleted?: boolean;
}

interface ApiLabel {
  name: string;
  color?: string;
}

interface ApiComment {
  content: string;
  posted_at: string;
  posted_uid?: string | null;
}

interface ApiUser {
  id: string;
  full_name?: string;
}

interface ApiCollaborator {
  id: string;
  name?: string;
}

interface Page<T> {
  results: T[];
  next_cursor?: string | null;
}

/** Todoist's colour names and their hex values (developer docs, "Colors"). */
const TODOIST_COLORS: Readonly<Record<string, string>> = {
  berry_red: "#b8256f",
  red: "#db4035",
  orange: "#ff9933",
  yellow: "#fad000",
  olive_green: "#afb83b",
  lime_green: "#7ecc49",
  green: "#299438",
  mint_green: "#6accbc",
  teal: "#158fad",
  sky_blue: "#14aaf5",
  light_blue: "#96c3eb",
  blue: "#4073ff",
  grape: "#884dff",
  violet: "#af38eb",
  lavender: "#eb96eb",
  magenta: "#e05194",
  salmon: "#ff8d85",
  charcoal: "#808080",
  grey: "#b8b8b8",
  taupe: "#ccac93",
};

function scrub(message: string, key: string): string {
  return key ? message.split(key).join("***") : message;
}

/** A datetime with a zone designator (`Z` or an offset), as opposed to a floating one or a plain date. */
const ZONED_DATETIME = /T.*(?:Z|[+-]\d{2}:?\d{2})$/i;

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * The calendar day and, for a datetime, its local clock: zoned datetimes in local time, others as
 * written. `time` is the displayed `HH:MM`; `clock` is the full-precision `HH:MM:SS[.fff]` to sort on.
 */
function dueMoment(date: string): { day: string; time?: string; clock?: string } {
  if (ZONED_DATETIME.test(date)) {
    const parsed = new Date(date);
    if (!Number.isNaN(parsed.getTime())) {
      const time = `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`;
      const ms = String(parsed.getMilliseconds()).padStart(3, "0");
      return { day: localISODate(parsed), time, clock: `${time}:${pad2(parsed.getSeconds())}.${ms}` };
    }
  }
  const m = /T(\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?/.exec(date);
  if (!m) return { day: date.slice(0, 10) };
  const clock = `${m[1]}:${m[2] ?? "00"}.${(m[3] ?? "").padEnd(3, "0")}`;
  return { day: date.slice(0, 10), time: m[1], clock };
}

/** A due's sort key: `YYYY-MM-DDT` plus the full local clock when timed, so an all-day due sorts first in its day. */
function dueKey(due: TodoTask["due"]): string | null {
  if (!due) return null;
  const { day, clock } = dueMoment(due.date);
  return `${day}T${clock ?? ""}`;
}

/**
 * Todo order: by due day and time (oldest first, so overdue, then today, then later; an all-day
 * due before timed ones that day), no due last; then priority (p1 first). Equal todos compare 0,
 * so a stable sort keeps Todoist order.
 */
export function compareTodos(a: RawTodoTask, b: RawTodoTask): number {
  const ka = dueKey(a.due);
  const kb = dueKey(b.due);
  if (ka !== kb) {
    if (ka === null) return 1;
    if (kb === null) return -1;
    return ka < kb ? -1 : 1;
  }
  return a.priority - b.priority;
}

/** A sync API `due` argument (see "Due dates" in the Todoist API v1 docs). */
interface SyncDue {
  date: string;
  string?: string;
  is_recurring?: boolean;
  timezone?: string;
  lang?: string;
}

/** `at` moved to `day` at the same clock time in the server's own zone (zone unknown). */
function movedLocally(at: Date, day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const out = new Date(at);
  out.setFullYear(y!, m! - 1, d!);
  return out;
}

/** The wall clock of `at` in `zone`, as UTC fields; null when the zone is invalid. */
function wallClock(at: Date, zone: string): number[] | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    }).formatToParts(at);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return [get("year"), get("month"), get("day"), get("hour"), get("minute"), get("second")];
  } catch {
    return null;
  }
}

/** The offset of `zone` from UTC at `at`, in ms. */
function zoneOffset(at: Date, zone: string): number {
  const [y, mo, d, h, mi, s] = wallClock(at, zone)!;
  return Date.UTC(y!, mo! - 1, d!, h!, mi!, s!) - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * `at` moved to `day` keeping its wall-clock time in `zone`, using the zone's offset on the
 * target date (re-checked once, so a DST switch in between shifts the instant, not the clock).
 * Null when the zone is invalid.
 */
function movedInZone(at: Date, day: string, zone: string): Date | null {
  const clock = wallClock(at, zone);
  if (!clock || clock.some(Number.isNaN)) return null;
  const [, , , h, mi, s] = clock;
  const [y, mo, d] = day.split("-").map(Number);
  const wall = Date.UTC(y!, mo! - 1, d!, h!, mi!, s!);
  let instant = wall - zoneOffset(at, zone);
  instant = wall - zoneOffset(new Date(instant), zone);
  return new Date(instant);
}

/**
 * The due that moves `due` to `day`: a datetime keeps its time of day — a floating one as
 * written, a zoned one at the same wall clock in the task's zone, as an instant in UTC — and its zone. A
 * recurring due re-sends its recurrence string, so Todoist moves this iteration and keeps the
 * rule (a date alone would make it a one-off task). This is what Todoist's own reschedule
 * sends (`item_update` with `date` + `string` + `is_recurring` + `timezone` + `lang`).
 */
function movedDue(due: ApiTask["due"], day: string): SyncDue {
  const out: SyncDue = { date: day };
  if (!due?.date) return out;
  if (ZONED_DATETIME.test(due.date)) {
    const at = new Date(due.date);
    if (!Number.isNaN(at.getTime())) {
      const moved = (due.timezone ? movedInZone(at, day, due.timezone) : null) ?? movedLocally(at, day);
      out.date = moved.toISOString().replace(/\.000Z$/, "Z");
    }
  } else if (due.date.length > 10) {
    out.date = day + due.date.slice(10);
  }
  if (due.is_recurring) {
    if (due.string) out.string = due.string;
    out.is_recurring = true;
  }
  if (due.timezone) out.timezone = due.timezone;
  if (due.lang) out.lang = due.lang;
  return out;
}

function uiPriority(api: number | undefined): 1 | 2 | 3 | 4 {
  switch (api) {
    case 4:
      return 1;
    case 3:
      return 2;
    case 2:
      return 3;
    default:
      return 4;
  }
}

/**
 * The tail of the pending label writes per (API key, task). Providers are created per request,
 * so a read-modify-write of a task's labels is chained here at module level: writes for one task
 * run in arrival order and the last requested state wins. An entry is dropped once idle.
 */
const labelWrites = new Map<string, Promise<void>>();

function serializedLabelWrite(key: string, id: string, write: () => Promise<void>): Promise<void> {
  const slot = `${key}\u0000${id}`;
  const run = (labelWrites.get(slot) ?? Promise.resolve()).then(write);
  const tail = run.catch(() => {});
  labelWrites.set(slot, tail);
  void tail.then(() => {
    if (labelWrites.get(slot) === tail) labelWrites.delete(slot);
  });
  return run;
}

export function todoistProvider(
  key: string,
  fetchImpl: typeof fetch = fetch,
  now: () => Date = () => new Date(),
): TodoProvider {
  /** A JSON request; a `URLSearchParams` body is sent form-encoded (the sync endpoint's format). */
  async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
    const form = body instanceof URLSearchParams;
    if (body !== undefined) headers["Content-Type"] = form ? "application/x-www-form-urlencoded" : "application/json";
    let res: Response;
    try {
      res = await fetchImpl(`${BASE}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : form ? body.toString() : JSON.stringify(body),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(scrub(`Todoist ${method} ${path} failed: ${reason}`, key));
    }
    if (res.status === 401) throw new TodoAuthError("Todoist rejected the API key");
    if (!res.ok) throw new Error(scrub(`Todoist ${method} ${path} failed with status ${res.status}`, key));
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async function listAll<T>(path: string, params: Record<string, string>): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | null | undefined = null;
    do {
      const query = new URLSearchParams(params);
      if (cursor) query.set("cursor", cursor);
      const page: Page<T> = await request<Page<T>>("GET", `${path}?${query.toString()}`);
      out.push(...(page.results ?? []));
      cursor = page.next_cursor;
    } while (cursor);
    return out;
  }

  /** Section names learned from listSections / ensureSection, keyed by id. */
  const sectionNames = new Map<string, string>();

  async function listSections(projectId: string): Promise<Named[]> {
    const sections = (await listAll<Named>("/sections", { project_id: projectId })).map((s) => ({
      id: s.id,
      name: s.name,
    }));
    for (const s of sections) sectionNames.set(s.id, s.name);
    return sections;
  }

  function toTask(t: ApiTask, labelColors: Map<string, string>, commentCounts: Map<string, number>): RawTodoTask {
    const task: RawTodoTask = {
      id: t.id,
      title: t.content,
      description: t.description ?? "",
      recurring: t.due?.is_recurring === true,
      priority: uiPriority(t.priority),
      commentCount: commentCounts.get(t.id) ?? 0,
      section: (t.section_id && sectionNames.get(t.section_id)) ?? "",
      labels: (t.labels ?? []).map((name) => {
        const color = labelColors.get(name);
        return color ? { name, color } : { name };
      }),
      url: taskUrl(t.id),
    };
    if (t.due?.date) {
      const { day, time } = dueMoment(t.due.date);
      const today = localISODate(now());
      task.due = {
        date: t.due.date,
        ...(time ? { time } : {}),
        ...(task.recurring && t.due.string ? { string: t.due.string } : {}),
        isOverdue: day < today,
        isToday: day === today,
      };
    }
    return task;
  }

  async function findProject(name: string): Promise<string | null> {
    return (await listAll<Named>("/projects", {})).find((p) => p.name === name)?.id ?? null;
  }

  /** A name lookup whose non-auth failures fall back, so comments still load without names. */
  async function lookupOr<T>(load: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await load();
    } catch (err) {
      if (err instanceof TodoAuthError) throw err;
      return fallback;
    }
  }

  let userNames: Promise<Map<string, string>> | undefined;
  function currentUser(): Promise<Map<string, string>> {
    userNames ??= lookupOr(async () => {
      const user = await request<ApiUser>("GET", "/user");
      return new Map(user?.id && user.full_name ? [[String(user.id), user.full_name]] : []);
    }, new Map<string, string>());
    return userNames;
  }

  let labelHex: Promise<Map<string, string>> | undefined;
  /** Personal label name → hex colour, loaded once; non-auth failures leave labels uncoloured. */
  function labelColors(): Promise<Map<string, string>> {
    labelHex ??= lookupOr(async () => {
      const labels = await listAll<ApiLabel>("/labels", {});
      return new Map(
        labels.flatMap((l) => {
          const hex = l.color ? TODOIST_COLORS[l.color] : undefined;
          return hex ? [[l.name, hex] as const] : [];
        }),
      );
    }, new Map<string, string>());
    return labelHex;
  }

  /**
   * Live comment counts by task id, from one full sync of `notes` (a task's `note_count` is not
   * reliable). Non-auth failures, a malformed answer included, leave every count at 0.
   */
  function commentCounts(): Promise<Map<string, number>> {
    return lookupOr(async () => {
      const form = new URLSearchParams({ sync_token: "*", resource_types: JSON.stringify(["notes"]) });
      const res = await request<{ notes?: ApiNote[] }>("POST", "/sync", form);
      if (!Array.isArray(res?.notes)) throw new Error("Todoist sync answered without notes");
      const counts = new Map<string, number>();
      for (const n of res.notes) {
        if (n.is_deleted || !n.item_id) continue;
        const id = String(n.item_id);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      return counts;
    }, new Map<string, number>());
  }

  /** Runs one sync command; a command Todoist refuses in `sync_status` throws. */
  async function syncCommand(type: string, args: Record<string, unknown>): Promise<void> {
    const uuid = randomUUID();
    const form = new URLSearchParams({ commands: JSON.stringify([{ type, uuid, args }]) });
    const res = await request<{ sync_status?: Record<string, unknown> }>("POST", "/sync", form);
    const status = res?.sync_status?.[uuid];
    if (status === "ok") return;
    const reason =
      status && typeof status === "object" && "error" in status ? String(status.error) : "no status";
    throw new Error(scrub(`Todoist ${type} failed: ${reason}`, key));
  }

  const ensuredLabels = new Map<string, Promise<void>>();
  /** Creates the personal label `name` unless it exists; once per provider (a failure retries). */
  function ensureLabel(name: string): Promise<void> {
    let found = ensuredLabels.get(name);
    if (!found) {
      found = (async () => {
        const labels = await listAll<ApiLabel>("/labels", {});
        if (!labels.some((l) => l.name === name)) await request<ApiLabel>("POST", "/labels", { name });
      })();
      found.catch(() => ensuredLabels.delete(name));
      ensuredLabels.set(name, found);
    }
    return found;
  }

  const collaboratorNames = new Map<string, Promise<Map<string, string>>>();
  function collaborators(projectId: string): Promise<Map<string, string>> {
    let found = collaboratorNames.get(projectId);
    if (!found) {
      found = lookupOr(async () => {
        const list = await listAll<ApiCollaborator>(
          `/projects/${encodeURIComponent(projectId)}/collaborators`,
          {},
        );
        return new Map(list.filter((c) => c.name).map((c) => [String(c.id), c.name!]));
      }, new Map<string, string>());
      collaboratorNames.set(projectId, found);
    }
    return found;
  }

  return {
    findProject,

    async ensureProject(name) {
      const existing = await findProject(name);
      if (existing) return existing;
      return (await request<Named>("POST", "/projects", { name })).id;
    },

    async ensureSection(projectId, name) {
      const existing = (await listSections(projectId)).find((s) => s.name === name);
      if (existing) return existing.id;
      const created = await request<Named>("POST", "/sections", { name, project_id: projectId });
      sectionNames.set(created.id, name);
      return created.id;
    },

    listSections,

    async listTasks(projectId, sectionIds) {
      if (sectionIds.some((id) => !sectionNames.has(id))) await listSections(projectId);
      const raw: ApiTask[] = [];
      for (const sectionId of sectionIds) {
        raw.push(...(await listAll<ApiTask>("/tasks", { project_id: projectId, section_id: sectionId })));
      }
      const [colors, counts] = await Promise.all([
        raw.some((t) => t.labels?.length) ? labelColors() : new Map<string, string>(),
        commentCounts(),
      ]);
      return raw.map((t) => toTask(t, colors, counts));
    },

    async closeTask(id) {
      await request<void>("POST", `/tasks/${encodeURIComponent(id)}/close`);
    },

    async setDue(id, day) {
      // dropRecurrence is enforced by the route (409 when removing a recurring todo's date without it).
      if (day === null) return syncCommand("item_update", { id, due: null });
      const task = await request<ApiTask>("GET", `/tasks/${encodeURIComponent(id)}`);
      await syncCommand("item_update", { id, due: movedDue(task?.due, day) });
    },

    setLabel(id, label, on) {
      return serializedLabelWrite(key, id, async () => {
        const path = `/tasks/${encodeURIComponent(id)}`;
        const labels = (await request<ApiTask>("GET", path))?.labels ?? [];
        if (labels.includes(label) === on) return;
        if (on) await ensureLabel(label);
        const next = on ? [...labels, label] : labels.filter((l) => l !== label);
        await request<ApiTask>("POST", path, { labels: next });
      });
    },

    async renameTask(id, title) {
      await request<ApiTask>("POST", `/tasks/${encodeURIComponent(id)}`, { content: title });
    },

    async listComments(taskId, projectId) {
      const comments = await listAll<ApiComment>("/comments", { task_id: taskId });
      const uids = new Set(comments.flatMap((c) => (c.posted_uid ? [String(c.posted_uid)] : [])));
      const known = new Map(uids.size ? await currentUser() : []);
      if (projectId && [...uids].some((uid) => !known.has(uid))) {
        for (const [id, name] of await collaborators(projectId)) if (!known.has(id)) known.set(id, name);
      }
      return comments.map((c) => {
        const author = c.posted_uid ? known.get(String(c.posted_uid)) : undefined;
        return { ...(author ? { author } : {}), postedAt: c.posted_at, content: c.content };
      });
    },
  };
}
