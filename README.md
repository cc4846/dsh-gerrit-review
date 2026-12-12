# dsh-gerrit-review

**English** · [简体中文](README.zh.md)

A DeepSeek Harness plugin that puts Gerrit review work in the session sidebar: track the
changes you care about, see their check state, votes and inline review comments, hand the
comments you want fixed to the agent, and resolve them on Gerrit when the fix is done.

![Gerrit Review panel](docs/preview.svg)

## What it does

- **Tracks changes per session.** Paste a change number, a Gerrit link or a `Change-Id` and
  the change joins this session's list. Each row shows the subject, patch set, owner, vote
  labels and the check states Gerrit reports.
- **Starts with your own work.** The panel opens on the changes Gerrit considers yours, grouped
  like Gerrit's *Your* menu: awaiting your attention, submitted by you, waiting on your review,
  and ones you are CC'd on. One click tracks any of them, so other people's changes only show
  up when you search for them. The list is cached for 20 seconds; *Refresh* forces a fresh read.
  Once tracked, a change leaves this queue and the search results and lives only under
  *Tracked*, so it never shows up twice.
- **Finds what you have not tracked yet.** The search box has three scopes: *My changes*
  (`owner`, `reviewer` and `cc` of you), *All open* (`is:open`), and *Custom query* — a Gerrit
  query of your own. Matches get a *Track* button each, and the result header names the query
  that actually ran.
- **Reads the review.** Expanding a row loads the inline comments grouped by file, marks the
  unresolved ones, tags comments from your configured bot accounts, and shows the change's
  patch with added/removed line colouring.
- **Hands work to the agent.** Tick the comments you want fixed, press *Hand to agent*, and
  the panel inserts them into the composer as numbered quotes —
  `## Review Comment 1`, `file:line`, and the comment text. It never sends for you; you add
  your own framing and submit. If the composer cannot take a quote — the input is busy, or
  the conversation service is not there — the same text is written to
  `.scratch/gerrit-review-<change>.md` instead, so the handoff is never silently lost.
- **Closes the loop.** Once the fix is in you can answer the comment where it lives: every
  comment has a *Reply* link, and on an unresolved thread *Send and resolve* posts your answer
  as a reply to that comment and marks the thread resolved in the same review. Ticking a batch
  and pressing *Resolve* still works for fixes that need no words.
- **Opens as a floating window.** *Float* moves the tab into a resizable window sized for the
  screen, so long review comments stay readable when the sidebar column is narrow.
- **Reads before it tracks.** Every row under *My changes* shows how many comments are still
  unresolved and opens them in place, so deciding whether a change deserves attention never
  requires pinning it into the Session first. Tracking is what you do once you want to reply,
  resolve, or hand a comment to the agent.
- **Nudges quietly.** When a change waiting on you — *waiting on me* or *review requested* —
  gains unresolved comments, a small toast points at them once, tracked or not. It folds
  itself after 20 seconds and never repeats the same count. The reminder can be switched off
  on the plugin's configuration page.

Everything is read-only by default except two deliberate writes: resolving comment threads and
posting a reply. Against Gerrit itself nothing else changes — the panel has no +2, submit,
abandon or push button.

## Install

The plugin is a plain ESM package with no build step, so DSH installs it straight from any of
the sources below. Open **Plugins → Add plugin** and give it the source.

1. **GitHub (recommended).** Paste the repository address:

   ```
   https://github.com/cc4846/dsh-gerrit-review
   ```

   This follows the default branch; reinstall from the same source to update. Append a
   `#<ref>` to pin a revision, e.g. `github:cc4846/dsh-gerrit-review#v0.5.0`.

2. **A source download.** `git clone` the repository, or download it as a ZIP and extract it.
   Enter the absolute path of the extracted directory in the same dialog. Nothing to build.

3. **A release.** Download the package attached to the GitHub release for the version you
   want, extract it, and install that directory the same way as step 2.

The plugin tooling takes the same sources:

```
plugin_manager  action: install_bundle  target: github:cc4846/dsh-gerrit-review
plugin_manager  action: install_bundle  target: <absolute path to the directory>
```

DSH composes the bundle from the package's `cordis.patch.yml`; nothing else needs editing.

## Configure

Press the **Review** button in a Session's header — it sits right of the Session title, after
the session-manager actions, and toggles the panel open and closed. The panel is a
right-sidebar tab, so it can also be reached from the tab strip or the guide page.

Address, username, password, the refresh cadence and the quiet reminder are a **one-time
configuration** kept by DSH in the plugin's settings and shared by every Session; the review
panel itself has no settings form:

1. Open the DSH **Settings** dialog and pick **Gerrit Review** on its left (the plugin ships
   that section; the **Plugins** page's **Configure** control on the **gerrit-review** row
   opens the same form).
2. Fill in the **Gerrit address**, **Username** and **HTTP password**, set the **refresh
   interval** (seconds, `0` = manual only), switch the **quiet reminder** on or off, and press
   **Save**.

- **Gerrit address** — the HTTP front end, including the port, for example
  `http://gerrit.example.com:8088`. The plugin talks to `/a/...` on this base, so it must be
  the address where Gerrit's authenticated REST API answers.
- **Username** — your Gerrit account name (the one in the change list, not your e-mail).
- **HTTP password** — generate it in Gerrit under **Settings → HTTP Credentials →
  Generate new password**. The password box is write-only: saving again with the box left
  empty keeps the stored value and never shows it back. A `GERRIT_HTTP_PASSWORD` environment
  variable, when configured, takes priority for headless use.
- **Quiet reminder** — on by default: when a change waiting on you gains unresolved comments, a
  toast points at them once, without tracking it first. Turn it off to stop the nudges; nothing
  else changes.

**Test connection** probes the address and credentials with the values currently in the boxes,
without saving them; the verdict (works, 401, unreachable, not Gerrit) appears right under the
buttons. An empty password box is tested with the stored secret, exactly what Save would keep.

Until the connection is configured the panel shows a hint pointing at **Settings → Gerrit
Review**; press **Refresh** after saving.

The section is driven by the plugin's own configuration endpoints, not by DSH's settings
namespace — a third-party bundle does not get one — so the form is always there and always
saves. The same form is also reachable from the **Plugins** page through the `gerrit-review`
row's **Configure** control.

Optional settings are not on the form; they live in the plugin's configuration block
(`cordis.patch.yml`) and need a plugin restart:

| Key | Default | Meaning |
| --- | --- | --- |
| `botAuthors` | `[]` | Accounts treated as automated reviewers, matched against Gerrit username, e-mail and display name. Their comments get an **AI** tag and the *Only unresolved AI comments* button. Empty by default — nothing is assumed. |
| `defaultQuery` | `is:open` | The query the Search button runs when the box is empty. |
| `diffLimitLines` | `2000` | How much of a patch the panel renders before it truncates. Hard cap 20000. |
| `pollIntervalMs` | `180000` | How often an open panel repaints itself, in milliseconds. The Settings form edits it in seconds between 30 and 1800; `0` disables automatic refresh and leaves only the Refresh button. A hidden panel backs off to a doubling interval capped at ten minutes. |

## The review loop

```
Gerrit change  →  panel reads comments  →  you tick what to fix  →  quotes land in the composer
                                                                          ↓
                          Gerrit shows the threads resolved  ←  you press Resolve  ←  agent fixes, you review
```

The handoff is deliberately manual: the plugin puts text in your composer and leaves the
caret there. Nothing is submitted on your behalf, and the agent's output comes back to you
for review before anything touches Gerrit.

## Agent tool

The Host half registers one tool, `gerrit_review`. The agent can call it with a change number
to read the comments (optionally `unresolvedOnly: true`) plus the change subject and URL, so
it can pull the full thread after you hand over a summary. It reads; it never writes.

## Use from Codex / ChatGPT desktop

`codex/` in this repository is the same review capability as a Codex plugin: a stdio MCP
server (`codex/lib/mcp-server.js`) plus a skill (`codex/skills/gerrit-review/SKILL.md`),
sharing `lib/gerrit-core.js` with the sidebar.

```bash
# from the repository root: register the repo as a marketplace, then install
codex plugin marketplace add .
codex plugin add gerrit-review@dsh-gerrit-review
```

After that, ask Codex for "what is waiting on my Gerrit review" or "fix the comments on
change 12345" and it works through the ten MCP tools (`gerrit_my_changes`,
`gerrit_change_detail`, `gerrit_reply`, …).

Configuration comes from the MCP environment (`GERRIT_URL`, `GERRIT_USERNAME`,
`GERRIT_HTTP_PASSWORD`) or `%APPDATA%\dsh-gerrit-review\config.json`
(`~/.config/dsh-gerrit-review/config.json` on Linux/macOS). Environment variables win, and
the file can be the same one the sidebar uses.

Limits: ChatGPT desktop and Codex have no sidebar UI, only skills + MCP, so the conversational
review loop works (list, search, detail, patch, reply, Done, handoff) while the panel, the
floating window and the notifications stay DSH-only.

After changing the shared core, run `node tools/sync-codex.mjs` to refresh `codex/lib/`;
`--check` pins the bundle in CI.

## Requirements

- DSH `>=0.2.2-rc.3 <0.3.0`
- Node `>=20` (the bundled runtime satisfies this)
- A Gerrit with the REST API enabled and an HTTP password for your account

## Notes and limits

- **HTTP, not SSH.** Gerrit's SSH review commands cannot carry the `unresolved` flag, so the
  resolve step needs the REST API. This plugin therefore has no SSH transport at all: if your
  Gerrit exposes only port 29418, it reports that it cannot reach the address rather than
  half-working.
- **No SSH key handling.** The plugin never reads or copies a private key, and it runs no git
  commands at all.
- **One change, one ref key.** Changes are keyed `gerrit:<host>/<project>#<number>`, so the
  same change number in two projects stays two rows.
- **Patches come over REST**, base64-decoded from `/revisions/<rev>/patch`. Nothing is fetched
  through `refs/changes/…`, which is why no SSH access is required for the diff view either.
- **The "your changes" list is a Gerrit search.** It runs `is:open attention:self`,
  `owner:self`, `reviewer:self` and `cc:self` in one batch, ten rows each. On a Gerrit older
  than 3.3 the *Attention* group reports an error and the other three still load.
- Tracked changes live in `~/.dsh/gerrit-review/state.json`. All three live in the plugin
  configuration (a configured `GERRIT_HTTP_PASSWORD` environment variable takes priority).

## Licence

MIT — see [LICENSE](LICENSE).
