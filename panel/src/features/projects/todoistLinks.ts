/**
 * Links into the Todoist app (`todoist://` URL schemes), which open the installed app rather
 * than the web. The add link prefills Quick Add syntax, so the app files the new todo under the
 * provider project and the write section by the pavilio-todo convention.
 */

/** The Todoist project every todo lives in (server: `TODO_PROJECT`). */
const TODO_PROJECT = "Pavilio";

/** Opens the app's add view with `[project]` and `#Pavilio /<section>` filled in. */
export function todoistAddUrl(project: string, section: string): string {
  const content = `[${project}]  #${TODO_PROJECT} /${section} `;
  return `todoist://addtask?content=${encodeURIComponent(content)}`;
}

/** Opens one task in the app. */
export function todoistTaskUrl(taskId: string): string {
  return `todoist://task?id=${encodeURIComponent(taskId)}`;
}
