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
- **Shows local changes.** The same tab lists `git status` of the session's repository with
  per-file added/deleted counts, so you can compare the working tree against what Gerrit has.
- **Isolates tasks in a worktree.** One click creates `../<repo>-cl<number>` on branch
  `review/cl<number>/ps<patch set>` and applies that patch set into it. Nothing is deleted
  automatically; creating and removing both ask for confirmation in a dialog first.
- **Opens as a floating window.** *Float* moves the tab into a resizable window sized for the
  screen, so long review comments stay readable when the sidebar column is narrow.
- **Nudges quietly.** When new unresolved comments appear on a tracked change, a small toast
  points at them once. It folds itself after 20 seconds and never repeats the same count.

Everything is read-only by default except three deliberate writes: resolving comment threads,
posting a reply, and creating a worktree on disk. Against Gerrit itself nothing else changes — the
panel has no +2, submit, abandon or push button.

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
right-sidebar tab, so it can also be reached from the tab strip or the guide page. Then press
**Settings** and fill in three fields.

1. **Gerrit address** — the HTTP front end, including the port, for example
   `http://gerrit.example.com:8088`. The plugin talks to `/a/...` on this base, so it must be
   the address where Gerrit's authenticated REST API answers.
2. **Username** — your Gerrit account name (the one in the change list, not your e-mail).
3. **HTTP password** — generate it in Gerrit under **Settings → HTTP Credentials →
   Generate new password**. Paste it once. It is stored through the DSH credentials service
   under the reference `GERRIT_HTTP_PASSWORD` and never written to this plugin's own files;
   the panel can tell you whether a password is stored but can never read it back.

Press **Test connection** to confirm; the panel shows the Gerrit version it found.

Optional settings live in the plugin's configuration block:

| Key | Default | Meaning |
| --- | --- | --- |
| `botAuthors` | `[]` | Accounts treated as automated reviewers, matched against Gerrit username, e-mail and display name. Their comments get an **AI** tag and the *Only unresolved AI comments* button. Empty by default — nothing is assumed. |
| `defaultQuery` | `is:open` | The query the Search button runs when the box is empty. |
| `diffLimitLines` | `2000` | How much of a patch the panel renders before it truncates. Hard cap 20000. |
| `resolveMessage` | `''` | Optional message posted alongside a resolve action. |
| `pollIntervalMs` | `60000` | How often an open panel repaints itself. Floored at 60 s because each tick costs one Gerrit round trip per tracked change; `0` disables automatic refresh and leaves only the Refresh button. A hidden panel backs off to a doubling interval capped at ten minutes. |
| `baseUrl` / `username` | `''` | Initial values for the settings form, useful when the plugin is pre-provisioned. |

## The review loop

```
Gerrit change  →  panel reads comments  →  you tick what to fix  →  quotes land in the composer
                                                                          ↓
                          Gerrit shows the threads resolved  ←  you press Resolve  ←  agent fixes, you review
```

The handoff is deliberately manual: the plugin puts text in your composer and leaves the
caret there. Nothing is submitted on your behalf, and the agent's output comes back to you
for review before anything touches Gerrit.

## Worktrees

`Create worktree` is how two review tasks stay apart. The plugin runs

```
git worktree add --detach -b review/cl<number>/ps<patch set> ../<repo>-cl<number> HEAD
```

then applies the change's patch into the new tree with `git apply --3way`. The tree is a
separate directory, so edits for one review never mix with another. It is created once and
stays until you remove it; the panel asks for a second click before deleting anything.

## Agent tool

The Host half registers one tool, `gerrit_review`. The agent can call it with a change number
to read the comments (optionally `unresolvedOnly: true`) plus the change subject and URL, so
it can pull the full thread after you hand over a summary. It reads; it never writes.

## Requirements

- DSH `>=0.2.2-rc.3 <0.3.0`
- Node `>=20` (the bundled runtime satisfies this)
- A Gerrit with the REST API enabled and an HTTP password for your account
- `git` on `PATH` for the local-changes and worktree features

## Notes and limits

- **HTTP, not SSH.** Gerrit's SSH review commands cannot carry the `unresolved` flag, so the
  resolve step needs the REST API. This plugin therefore has no SSH transport at all: if your
  Gerrit exposes only port 29418, it reports that it cannot reach the address rather than
  half-working.
- **No SSH key handling.** The plugin never reads or copies a private key. Its git calls use
  whatever identity your environment already has.
- **One change, one ref key.** Changes are keyed `gerrit:<host>/<project>#<number>`, so the
  same change number in two projects stays two rows.
- **Patches come over REST**, base64-decoded from `/revisions/<rev>/patch`. Nothing is fetched
  through `refs/changes/…`, which is why no SSH access is required for the diff view either.
- **The "your changes" list is a Gerrit search.** It runs `is:open attention:self`,
  `owner:self`, `reviewer:self` and `cc:self` in one batch, ten rows each. On a Gerrit older
  than 3.3 the *Attention* group reports an error and the other three still load.
- Tracked changes and worktree records live in `~/.dsh/gerrit-review/state.json`. Credentials
  do not.

## Licence

MIT — see [LICENSE](LICENSE).
