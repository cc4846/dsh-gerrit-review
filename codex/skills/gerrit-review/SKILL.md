---
name: gerrit-review
description: Review Gerrit changes from Codex — list your queue, read a change and its comment threads, review the patch, reply to threads, mark them Done, and write a handoff note. Use when the user mentions Gerrit, a change number, a review queue, or asks to answer reviewer comments on a change.
---

# Gerrit Review

The `gerrit` MCP server carries the same Gerrit account the DSH sidebar uses.
Every tool returns plain text; the thread ids and file paths it prints are the
arguments the reply tools need.

## Tools

| Tool | Use |
| --- | --- |
| `gerrit_connection` | Check the configured base URL, username and whether a password is present. Run it first when another tool reports a configuration error. |
| `gerrit_my_changes` | The open changes you own, review, are copied on, or that wait on you. Ask "what needs my review" and start here. |
| `gerrit_search_changes` | Any Gerrit query, e.g. `is:open owner:self`, `status:merged after:2026-01-01`, `change:I0123…`. |
| `gerrit_change_detail` | One change: metadata, votes, checks, patch set, and comment threads with Gerrit's resolution state. Accepts a number, a Gerrit URL, or a `Change-Id`. |
| `gerrit_change_comments` | Only the threads, with thread ids, file:line, and UNRESOLVED/resolved. |
| `gerrit_change_patch` | The unified diff of a patch set (current by default), truncated at a line cap. |
| `gerrit_reply` | Post a change message, or answer one thread (`commentId` + `file`). Add `resolve: true` to mark that thread Done with the same reply. |
| `gerrit_resolve_threads` | Mark several threads resolved, optionally with one message. |
| `gerrit_mark_done` | Mark exactly one thread Done with no text. |
| `gerrit_handoff_note` | Write the change and its unresolved threads to `<directory>/.scratch/gerrit-review-<n>.md` for a coding session. |

## Workflow

1. Read before writing: `gerrit_change_detail` (or `gerrit_change_comments`) to
   see which threads are still open and what each reviewer actually asked.
2. For a fix request, write the handoff note (`gerrit_handoff_note` with the
   workspace `directory`) or do the work directly, then answer the thread.
3. Reply inside the thread with `gerrit_reply` (`commentId` + `file` from the
   thread header). One reply per thread; do not post a change-wide message when
   the question belongs to a line.
4. Mark Done only when the code change is actually in the workspace and the
   reply explains it. `gerrit_mark_done` for a plain Done, `resolve: true` when
   the reply itself is the answer.

## Rules

- A thread's state lives on its **last reply**, which is why the tools print the
  thread id (the root comment) and not each comment's flag. Never resolve a
  thread twice, and never resolve one the user has not confirmed is addressed.
- Quote reviewer text exactly when summarising it; do not paraphrase a
  question you are about to answer.
- Writes are visible to the change owner and reviewers. Draft the wording, keep
  it to the point, and do not add "AI generated" boilerplate.
- The plugin never pushes to Gerrit: the owner pushes, this server only records
  the review answer.
- If `gerrit_connection` says the password is empty, tell the user to set
  `GERRIT_HTTP_PASSWORD` in the MCP environment (or the config file) instead of
  pasting the password into the conversation.
