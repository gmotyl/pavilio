/** The `todo` preferences: one slice of the registry `declarations.ts` assembles. */

import { oneOf } from "./codecs";
import { definePreference } from "./types";

/** How the Todo tab lays out its todos: one list, or due-date columns. */
export type TodoView = "list" | "columns";

export const todoPreferences = {
  /**
   * The Todo tab's List | Columns switch. A machine preference (design.md D10):
   * a wide screen at the desk and a laptop on the move may want different views.
   */
  todoView: definePreference<TodoView>({
    key: "todo.view", // was: nothing — new with the Columns view
    scope: "global",
    default: "list",
    codec: oneOf<TodoView>(["list", "columns"]),
    portable: true,
  }),
};
