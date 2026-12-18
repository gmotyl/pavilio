---
name: pavilio-todo
description: The single convention for project todos (where they live, how they are titled, how they are read) and the `/pavilio-todo <text>` command that adds one to the current project in one step. Use when the user invokes `/pavilio-todo`, says "add a todo", or whenever another skill writes or reads a project's todos — cite [[pavilio-todo]] instead of restating a mapping.
---

# Project todos

One place defines where a project's todos live. Every skill that writes or reads todos
(`pavilio-note`, `pavilio-note-batch`, `pavilio-session-end`, `pavilio-manager`,
`pavilio-session-start`) follows this convention and cites [[pavilio-todo]]; none restates its own
mapping.

## Convention

The convention is provider-neutral: it speaks of a todo provider, the provider's project and a section. Todoist is
the only provider today, reached through the Todoist MCP tools.

- **The provider's project** — every todo lives in the Todoist project `Pavilio`.
- **Todo section** — the project's `group` from `PROJECT.md` frontmatter (trimmed) if set, else the project name.
  So `quokka` with `group: acme` writes to section `acme`, and an ungrouped `gizmo` writes to
  section `gizmo`.
- **Read set** — reading a project's todos covers the group section plus the project-named section (one section when the project has no group).
  Within the read set, a todo belongs to the project by its project prefix or by sitting unprefixed in its own section.
- **Project prefix** — every title starts with `[project]` (`[quokka] Fix the export`). On read, also accept the legacy `Project:` prefix (`quokka: Fix the export`).
  A todo without a prefix in the project's own section belongs to that project.
- **Group todo** — a todo in the group section (only when the project's `group` differs from its name) whose title has no live project's prefix (`[name]` or `name:`, case-insensitive, for any live project dir under `projects/`, `archived/` excluded).
  It is listed for every project of the group. A todo in the group section carrying another project's prefix is that project's alone.
- **Claim** — renaming a group todo to `[project] <title>`, which makes it that project's todo.
  The panel's Todo tab offers this as `Add to <project>`; picking a group todo in session start claims it the same way.
- **Create if missing** — before writing, create the Todoist project `Pavilio` and the todo section when either is missing. Look them up first (`find-projects`, `find-sections`), so an existing one is never created twice.
- **Due dates** are the calling skill's business; this convention does not set them.

## Todoist is a required integration

When no Todoist MCP tools are available (no `add-tasks`, `find-tasks` or similar in the tool list),
do not fail silently and do not write the todo anywhere else. Tell the user Todoist is a required integration, then give them this prompt to paste into an agent:

> Add the Todoist MCP server to this workspace: in .mcp.json add a "todoist" server running
> `npx -y @doist/todoist-ai` with env TODOIST_API_KEY, and the same server in the mcp block of
> opencode.json. Ask me for the API key (Todoist → Settings → Integrations → Developer) and do not
> print it back. Then tell me to restart the agent and reload the panel.

The Todo tab in the panel shows the same prompt; keep the two identical.

## Command: `/pavilio-todo <text>`

Adds one todo to a project per the convention above.

1. **Resolve the project** in order: an explicit project in the argument, then the project folder containing the cwd, then the project of the conversation.
   When it is still unsure, ask once which project (see [[pavilio-ask]]) and add nothing until answered.
2. **Resolve the section** — read `projects/<project>/PROJECT.md` frontmatter for `group:`; the todo
   section is that group, or the project name when there is none.
3. **Build the task** — title `[project] <short title>`: a short imperative summary of the text,
   first letter capitalized. Any leftover detail (context, links, steps) goes to the description,
   not the title.
4. **Ensure and add** — check for the Todoist MCP (see above), create the Todoist project `Pavilio` and the todo section when missing, then add the task.
5. **Reply** in one line with the task link, for example `Added [pavilio] Fix the comments toggle → <link>`.

There is no draft confirmation: the invocation is the consent, so do not show a draft and wait. When
`<text>` is empty, ask once what the todo is.

## Example

In a session on `pavilio` (whose `group:` is `workspace`), `/pavilio-todo fix the comments toggle,
it resets after reload` adds `[pavilio] Fix the comments toggle` with description
`It resets after reload.` to section `workspace` of project `Pavilio`, and replies with its link.
