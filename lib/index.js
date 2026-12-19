/**
 * Host half of dsh-gerrit-review.
 *
 * Responsibilities:
 * - Talk to Gerrit over its authenticated REST API (HTTP password, Basic auth).
 * - Keep the list of changes tracked per session in a small JSON document under
 *   the DSH home; the connection settings come from the plugin's DSH
 *   configuration, edited under Settings → Gerrit Review (or the Plugins row).
 * - Expose everything to the sidebar panel through one HTTP route (`/gerrit-review`).
 * - Offer the review comments to the agent as a tool.
 *
 * The Client half (`./client.js`) owns all rendering; this module never touches
 * the DOM.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

import z from '@deepseek-ai/schemastery'

/** Sidebar tab identity; also the locale namespace and the body slot key. */
export const name = 'dsh-gerrit-review'

/**
 * Services this plugin cannot work without.
 *
 * Both are read on the child fiber `apply` mounts, because a profile patch entry
 * does not relay this export to the entry fiber.
 */
export const inject = ['connection', 'credentials', 'sessions', 'webServer']

/** Plugin-owned HTTP route carrying the panel's data. `/api` is reserved by the Gateway, this is not. */
const API_ROUTE = '/gerrit-review'

/** Credential reference holding the Gerrit HTTP password. Namespace-free by design: the UI writes it through the settings Remote. */
const CREDENTIAL_REF = 'GERRIT_HTTP_PASSWORD'

/** The one persisted document: the per-session tracked list. Connection settings live in the profile. */
const STATE_PATH = join(homedir(), '.dsh', 'gerrit-review', 'state.json')

/** Gerrit caps inline patch size itself; this is the render cap the panel promised. */

const ABSOLUTE_DIFF_LINE_CAP = 20000

/** Defaults for every option, and the shape the endpoint table reads. */
const CONFIG_DEFAULTS = {
  baseUrl: '',
  username: '',
  password: '',
  defaultQuery: 'is:open',
  botAuthors: [],
  diffLimitLines: 2000,
  resolveMessage: '',
  pollIntervalMs: 180000,
}

/** Lowest refresh interval the configuration form accepts, in seconds; zero turns polling off. */
const MIN_POLL_SECONDS = 30

/** Highest refresh interval the configuration form accepts, in seconds. */
const MAX_POLL_SECONDS = 1800

/** Longest row list one `query` call returns. */
const QUERY_LIMIT = 25

/**
 * The Gerrit scopes the panel's "my changes" section asks for, in display order.
 *
 * They mirror the Gerrit web UI's own menu: things waiting on me, what I
 * submitted, what I am asked to review, and what I am only copied on. A change
 * that shows up in two scopes is listed once, under the earlier one.
 */
const MINE_GROUPS = [
  { id: 'attention', query: 'is:open attention:self' },
  { id: 'owner', query: 'is:open owner:self' },
  { id: 'reviewer', query: 'is:open reviewer:self' },
  { id: 'cc', query: 'is:open cc:self' },
]

/** Longest row list one "my changes" scope returns. */
const MINE_LIMIT = 10

/** How long the "my changes" answer is reused, so polling does not cost four queries a minute. */
const MINE_CACHE_MS = 20000

/**
 * Plugin configuration, in schemastery form.
 *
 * DSH gives a plugin a configuration page only when its exported Config is a
 * schemastery schema with at least one volatile field: the settings service
 * derives a namespace from this schema, and the Settings dialog's Gerrit
 * section (like the Plugins row) renders a form on that namespace. Volatile
 * fields are live — a save applies to the running plugin — while the plain
 * ones are restart-only.
 *
 * `password` is a secret: the settings snapshot redacts it (presence arrives in
 * a separate sidecar), so the form shows an empty box and an empty box means
 * "leave the stored password alone". Unknown keys survive validation, so a
 * profile written for a newer release still loads here.
 */
export const Config = z.object({
  /** Gerrit HTTP base URL, e.g. `http://gerrit.example.com:8088`. Blank until configured. */
  baseUrl: z.string().default('').volatile(),
  /** Gerrit username the HTTP password belongs to. */
  username: z.string().default('').volatile(),
  /** HTTP password fallback when the credentials service holds none; prefer the credential. */
  password: z.string().role('secret').default('').volatile(),
  /** Query the panel's search box starts from. */
  defaultQuery: z.string().default('is:open'),
  /** Accounts treated as automated reviewers: matched against Gerrit username, e-mail and display name. */
  botAuthors: z.array(z.string()).default([]),
  /** Line cap for one rendered patch. */
  diffLimitLines: z.number().step(1).min(1).default(2000),
  /** Message posted when the panel resolves threads. */
  resolveMessage: z.string().default(''),
  /** Whether the tab reminds about unresolved threads while the panel is closed. */
  reminderEnabled: z.boolean().default(true).volatile(),
  /**
   * How often the open panel repaints itself, in milliseconds: every tick costs
   * one Gerrit round trip per tracked change, so the default is deliberately
   * relaxing. The configuration form edits it in seconds between
   * MIN_POLL_SECONDS and MAX_POLL_SECONDS; zero turns automatic refresh off and
   * the panel keeps only its manual Refresh button.
   */
  pollIntervalMs: z.number().default(180000).volatile(),
})

/** One failure with a stable code the panel can branch on. */
class GerritError extends Error {
  /**
   * @param code - stable machine code (`not-configured`, `auth`, `not-found`, `network`, `bad-input`, ...).
   * @param message - human text, already safe to show.
   */
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/**
 * Read the persisted document.
 * @returns the state, or an empty one when nothing was written yet.
 */
async function readState() {
  try {
    const text = await readFile(STATE_PATH, 'utf8')
    const parsed = JSON.parse(text)
    const local = parsed.local !== null && typeof parsed.local === 'object' ? parsed.local : {}
    return {
      tracked: parsed.tracked !== null && typeof parsed.tracked === 'object' ? parsed.tracked : {},
      local,
    }
  } catch {
    return { tracked: {}, local: {} }
  }
}

/**
 * Re-key the tracked list for the address currently configured.
 *
 * A tracked key embeds the Gerrit host (`gerrit:<host>/<project>#<n>`), so a
 * document saved against a different Gerrit — a test instance during
 * development, or a host that moved — yields keys that match nothing and fail
 * every refresh. Rewriting once at load keeps the rest of the code on one key
 * shape. Worktrees are left alone: they name directories already on disk.
 * @param state - the document just read.
 * @returns whether anything moved.
 */
function rehostTracked(state) {
  const base = baseUrlOf()
  if (base === '') return false
  const host = hostOf(base)
  const next = {}
  let changed = false
  for (const [key, entry] of Object.entries(state.tracked)) {
    const correct = refKey(host, entry.project, entry.number)
    next[correct] = entry
    if (correct !== key) changed = true
  }
  if (changed) state.tracked = next
  return changed
}

/**
 * Replace the persisted document atomically so a crash never leaves half a file.
 * @param state - the whole state to store.
 */
async function writeState(state) {
  await mkdir(dirname(STATE_PATH), { recursive: true })
  const disk = { tracked: state.tracked, local: state.local ?? {} }
  const temporary = `${STATE_PATH}.tmp`
  await writeFile(temporary, `${JSON.stringify(disk, null, 2)}\n`, 'utf8')
  await rename(temporary, STATE_PATH)
}

/**
 * Strip Gerrit's anti-XSSI prefix from a response body.
 * @param text - raw body.
 * @returns the JSON text without the magic line.
 */
function stripMagic(text) {
  if (text.startsWith(")]}'")) {
    const newline = text.indexOf('\n')
    return newline === -1 ? '' : text.slice(newline + 1)
  }
  return text
}

/**
 * Map an HTTP status onto the plugin's stable error codes.
 * @param status - response status.
 * @returns the code the panel switches on.
 */
function codeForStatus(status) {
  if (status === 401 || status === 403) return 'auth'
  if (status === 404) return 'not-found'
  if (status === 429) return 'rate-limited'
  if (status >= 500) return 'server'
  return 'request'
}

/**
 * Parse whatever the user pasted into a change number.
 *
 * Accepts a bare number, Gerrit deep links, `/c/<project>/+/<n>`, a ref key, or
 * text ending with the number. A `Change-Id` (`I...`) is not numeric, so it
 * comes back undefined here and is resolved by `lookupChangeId` instead.
 * @param input - raw text from the panel.
 * @returns the change number, or undefined when nothing numeric is present.
 */
function changeNumberFrom(input) {
  const text = input.trim()
  // A Gerrit URL (full, or the `#/c/...` fragment form) or a bare `/c/<project>/+/<n>` path.
  // The project segment may itself contain slashes, so it is matched lazily up to `/+/`.
  const url = /\/c\/(?:[^?\s]+?)\/\+\/(\d{1,9})/u.exec(text)
  if (url !== null) return Number(url[1])
  // A ref key in this plugin's own shape: `gerrit:<host>/<project>#<n>`.
  const keyed = /^gerrit:[^#\s]+#(\d{1,9})$/iu.exec(text)
  if (keyed !== null) return Number(keyed[1])
  // A lone change number, optionally prefixed with `#`.
  const lone = /^#?(\d{1,9})$/u.exec(text)
  if (lone !== null) return Number(lone[1])
  // Anything else may still end with the number, e.g. pasted `... 69856`.
  const trailing = /(?:^|\s)#?(\d{1,9})$/u.exec(text)
  if (trailing !== null) return Number(trailing[1])
  return undefined
}

/**
 * Pull a `Change-Id` out of pasted text.
 *
 * A commit message footer, a raw hash and a whole `Change-Id: I...` line all
 * yield the same 40-character id.
 * @param input - raw text from the panel.
 * @returns the id with its `I` prefix, or undefined when there is none.
 */
function changeIdFrom(input) {
  const found = /\bI[0-9a-f]{40}\b/u.exec(input)
  return found === null ? undefined : found[0]
}

/**
 * Turn pasted text into a change number, asking Gerrit when it is a `Change-Id`.
 *
 * @param ctx - host plugin context.
 * @param state - current settings.
 * @param input - raw text from the panel or from the agent.
 * @returns the change number.
 * @throws GerritError `bad-input` when the text holds neither a number nor a Change-Id.
 */
async function resolveChangeNumber(ctx, state, input) {
  const direct = changeNumberFrom(input)
  if (direct !== undefined) return direct
  const changeId = changeIdFrom(input)
  if (changeId === undefined) {
    throw new GerritError('bad-input', 'That is not a change number: paste a Gerrit change number, a change URL, a Change-Id, or a change number with surrounding text.')
  }
  return lookupChangeId(ctx, state, changeId)
}

/**
 * Ask Gerrit which change carries one `Change-Id`.
 *
 * `change:<id>` matches every project, so the first row is the answer; a change
 * id is unique to one commit even across branches.
 * @param ctx - host plugin context.
 * @param state - current settings.
 * @param changeId - the `I...` id.
 * @returns the change number.
 */
async function lookupChangeId(ctx, state, changeId) {
  const query = `/a/changes/?q=${encodeURIComponent(`change:${changeId}`)}&n=1`
  const rows = await gerritFetch(ctx, state, query)
  const first = Array.isArray(rows) ? rows[0] : undefined
  if (first === undefined || typeof first._number !== 'number') {
    throw new GerritError('not-found', `No change on this Gerrit carries Change-Id ${changeId}.`)
  }
  return first._number
}

/**
 * Build the flat ref key the state and the panel use.
 * @param host - Gerrit host authority.
 * @param project - project name.
 * @param number - change number.
 * @returns `gerrit:<host>/<project>#<number>`, lower-cased for stable comparison.
 */
function refKey(host, project, number) {
  return `gerrit:${host}/${project}#${number}`.toLowerCase()
}

/**
 * Read the changed lines of a unified diff into a compact file summary.
 * @param text - `git diff --numstat` output.
 * @returns per-file added/deleted counts.
 */
function parseNumstat(text) {
  const files = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    const [added, deleted, ...rest] = line.split('\t')
    const path = rest.join('\t')
    if (path === '') continue
    files.push({
      path,
      added: added === '-' ? null : Number(added),
      deleted: deleted === '-' ? null : Number(deleted),
    })
  }
  return files
}

/**
 * Everything the panel and the tool need to know about one tracked change.
 * @param ctx - host plugin context.
 * @param state - current persisted document.
 * @param key - `gerrit:<host>/<project>#<number>`.
 * @param options - `withDetail` pulls comments, votes and checks.
 * @returns the snapshot the panel renders.
 */
async function snapshotOf(ctx, state, key, options = {}) {
  const entry = key === undefined ? undefined : state.tracked[key]
  const number = entry === undefined ? options.number : entry.number
  if (number === undefined) throw new GerritError('not-tracked', `change ${key} is not tracked in this session`)
  const detail = await gerritFetch(ctx, state, `/a/changes/${String(number)}/detail?o=LABELS&o=DETAILED_LABELS&o=CURRENT_REVISION&o=CURRENT_COMMIT&o=MESSAGES&o=CHECK`)
  const current = detail.current_revision === undefined ? undefined : detail.revisions?.[detail.current_revision]
  const votes = []
  for (const [label, value] of Object.entries(detail.labels ?? {})) {
    for (const vote of value.all ?? []) {
      if (vote.value === 0 || vote.value === '0') continue
      votes.push({ label, value: Number(vote.value), who: vote.name ?? vote.username ?? '', username: vote.username ?? '' })
    }
  }
  const snapshot = {
    key,
    number: detail._number,
    project: detail.project,
    branch: detail.branch,
    subject: detail.subject,
    status: detail.status,
    owner: detail.owner === undefined ? '' : (detail.owner.name ?? detail.owner.username ?? ''),
    ownerUsername: detail.owner?.username ?? '',
    url: changeUrl(detail.project, detail._number, current?._number),
    patchSet: current === undefined ? undefined : {
      number: current._number,
      revision: current.commit,
      ref: `refs/changes/${String(detail._number % 100).padStart(2, '0')}/${String(detail._number)}/${String(current._number)}`,
      createdOn: current.created,
    },
    votes,
    unresolvedCount: 0,
    commentCount: 0,
  }
  if (options.withDetail !== true) return snapshot

  const [comments, checks] = await Promise.all([
    gerritFetch(ctx, state, `/a/changes/${String(detail._number)}/comments`).catch(() => null),
    current === undefined
      ? Promise.resolve(null)
      : gerritFetch(ctx, state, `/a/changes/${String(detail._number)}/revisions/${current.commit}/checks`).catch(() => null),
  ])
  const flat = []
  for (const [file, list] of Object.entries(comments ?? {})) {
    for (const item of list ?? []) {
      flat.push({
        id: item.id,
        file,
        line: typeof item.line === 'number' ? item.line : undefined,
        patchSet: item.patch_set,
        author: item.author?.name ?? item.author?.username ?? '',
        authorUsername: item.author?.username ?? '',
        authorEmail: item.author?.email ?? '',
        updated: item.updated ?? '',
        message: item.message ?? '',
        unresolved: item.unresolved === true,
        inReplyTo: item.in_reply_to,
      })
    }
  }
  // Gerrit keeps a thread's resolution state on its last reply, not on the
  // comment that started it: after Done, the original comment still carries
  // `unresolved: true` while the thread is closed. Fold each thread onto its
  // root so the panel shows (and counts) the state Gerrit shows.
  const byId = new Map(flat.map((item) => [item.id, item]))
  const rootOf = (item) => {
    let cursor = item
    const seen = new Set()
    while (cursor.inReplyTo !== undefined && byId.has(cursor.inReplyTo) && !seen.has(cursor.id)) {
      seen.add(cursor.id)
      cursor = byId.get(cursor.inReplyTo)
    }
    return cursor
  }
  const threads = new Map()
  for (const item of flat) {
    const root = rootOf(item)
    const list = threads.get(root.id) ?? []
    list.push(item)
    threads.set(root.id, list)
  }
  for (const [rootId, list] of threads) {
    const tail = list.reduce((latest, item) => (item.updated >= latest.updated ? item : latest))
    const resolved = tail.unresolved !== true
    for (const item of list) {
      item.isRoot = item.id === rootId
      item.unresolved = item.isRoot ? !resolved : false
    }
  }
  // Keep the file order Gerrit sent (it follows the patch), and only order by line
  // inside a file, so the list lines up with the diff the user is reading.
  const order = new Map()
  for (const item of flat) if (!order.has(item.file)) order.set(item.file, order.size)
  flat.sort((left, right) => (left.file === right.file
    ? (left.line ?? 0) - (right.line ?? 0)
    : order.get(left.file) - order.get(right.file)))
  snapshot.comments = flat
  snapshot.commentCount = flat.length
  snapshot.unresolvedCount = flat.filter((item) => item.unresolved).length
  snapshot.checks = (checks ?? []).map((check) => ({
    name: check.checker_name ?? check.name ?? '',
    state: normalizeCheckState(check.state),
    url: check.url ?? '',
    message: check.message ?? '',
  }))
  return snapshot
}

/**
 * Fold Gerrit's check states onto the five states the panel shows.
 * @param state - raw Gerrit checker state.
 * @returns `success | failure | pending | neutral | skipped`.
 */
function normalizeCheckState(state) {
  switch (state) {
    case 'SUCCESSFUL':
      return 'success'
    case 'FAILED':
      return 'failure'
    case 'SCHEDULED':
    case 'RUNNING':
    case 'NOT_STARTED':
      return 'pending'
    case 'SKIPPED':
      return 'skipped'
    default:
      return 'neutral'
  }
}

/**
 * Build the browser URL of a change (optionally at a patch set).
 * @param state - current settings.
 * @param project - project name.
 * @param number - change number.
 * @param patchSet - patch set number, when known.
 * @returns the absolute URL.
 */
function changeUrl(project, number, patchSet) {
  const base = baseUrlOf()
  const suffix = patchSet === undefined ? '' : `/${String(patchSet)}`
  return `${base}/c/${project}/+/${String(number)}${suffix}`
}

/**
 * Perform one authenticated Gerrit request.
 * @param ctx - host plugin context.
 * @param state - current settings (base URL and username).
 * @param path - path beginning with `/a/` so Gerrit feeds the authenticated endpoint.
 * @param init - extra fetch options.
 * @returns the parsed JSON body.
 */
async function gerritFetch(ctx, state, path, init = {}) {
  const base = baseUrlOf()
  if (base === '') {
    throw new GerritError('not-configured', 'The Gerrit address is not configured yet: open Settings → Gerrit Review, set it, then retry.')
  }
  const headers = { accept: 'application/json', ...(init.headers ?? {}) }
  const resolved = await ctx.credentials.resolve(CREDENTIAL_REF).catch(() => undefined)
  const configured = cfgText(settings.current.password, '')
  const secret = resolved === undefined ? (configured.trim() !== '' ? configured : secretOf()) : resolved.value
  if (secret !== '') {
    const token = Buffer.from(`${usernameOf()}:${secret}`, 'utf8').toString('base64')
    headers.authorization = `Basic ${token}`
  }
  const url = `${base}${path}`
  const control = new AbortController()
  const timer = setTimeout(() => control.abort(), 25000)
  try {
    const response = await fetch(url, { ...init, headers, signal: control.signal })
    const text = await response.text()
    const body = stripMagic(text)
    if (!response.ok) {
      const hint = response.status === 401 || response.status === 403
        ? 'The credentials are missing or rejected: the DSH settings must hold the Gerrit username, and either the DSH credential or the configured password must match it.'
        : body.slice(0, 300)
      throw new GerritError(codeForStatus(response.status), `Gerrit ${String(response.status)}: ${hint}`)
    }
    if (body.trim() === '') return null
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof GerritError) throw error
    if (error.name === 'AbortError') throw new GerritError('timeout', 'The Gerrit request timed out.')
    throw new GerritError('network', `Could not reach Gerrit: ${String(error.message)}`)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Decode the base64 patch Gerrit returns for one revision.
 * @param ctx - host plugin context.
 * @param state - current settings.
 * @param number - change number.
 * @param revision - commit hash of the patch set.
 * @returns the unified diff text.
 */
async function patchText(ctx, state, number, revision) {
  const encoded = await gerritFetch(ctx, state, `/a/changes/${String(number)}/revisions/${revision}/patch`)
  if (typeof encoded !== 'string' || encoded === '') return ''
  return Buffer.from(encoded, 'base64').toString('utf8')
}

/**
 * Truncate a patch to the line cap, reporting what was cut.
 * @param text - unified diff.
 * @param limit - maximum lines to keep.
 * @returns the kept text plus the truncation fact.
 */
function capDiff(text, limit) {
  const lines = text.split('\n')
  const cap = Math.min(limit > 0 ? limit : ABSOLUTE_DIFF_LINE_CAP, ABSOLUTE_DIFF_LINE_CAP)
  if (lines.length <= cap) return { text, truncated: false, totalLines: lines.length }
  return { text: lines.slice(0, cap).join('\n'), truncated: true, totalLines: lines.length }
}

/**
 * Post a review update: resolve threads and optionally add a message.
 * @param ctx - host plugin context.
 * @param state - current settings.
 * @param entry - tracked entry.
 * @param payload - `ids` (comment ids) plus optional `message`.
 * @returns how many threads the request carried.
 */
async function resolveThreads(ctx, state, entry, payload) {
  const ids = Array.isArray(payload.ids) ? payload.ids.filter((value) => typeof value === 'string') : []
  if (ids.length === 0) throw new GerritError('bad-input', 'No comment was selected to resolve.')
  const detail = await gerritFetch(ctx, state, `/a/changes/${String(entry.number)}/comments`)
  const comments = {}
  const wanted = new Set(ids)
  let carried = 0
  for (const [file, list] of Object.entries(detail ?? {})) {
    for (const item of list ?? []) {
      if (!wanted.has(item.id)) continue
      if (comments[file] === undefined) comments[file] = []
      comments[file].push({ id: item.id, unresolved: false })
      carried += 1
    }
  }
  if (carried === 0) throw new GerritError('stale', 'The selected comments changed on Gerrit; refresh and try again.')
  const message = typeof payload.message === 'string' && payload.message.trim() !== ''
    ? payload.message.trim()
    : undefined
  const body = { comments, notify: 'OWNER' }
  if (message !== undefined) body.message = message
  await gerritFetch(ctx, state, `/a/changes/${String(entry.number)}/revisions/current/review`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { resolved: carried }
}

/**
 * Map one change query row onto the flat shape the panel lists.
 * @param state - current settings, for the browser URL.
 * @param row - Gerrit `ChangeInfo`.
 * @returns the row the panel renders.
 */
function mapQueryRow(state, row) {
  return {
    number: row._number,
    project: row.project,
    branch: row.branch,
    subject: row.subject,
    status: row.status,
    owner: row.owner === undefined ? '' : (row.owner.name ?? row.owner.username ?? ''),
    url: changeUrl(row.project, row._number),
    updated: row.updated,
  }
}

/**
 * Ask Gerrit for the changes matching one query.
 * @param ctx - host plugin context.
 * @param state - current settings.
 * @param query - a Gerrit search expression, operators included.
 * @param limit - maximum rows.
 * @returns the mapped rows.
 */
async function queryChanges(ctx, state, query, limit) {
  const rows = await gerritFetch(
    ctx,
    state,
    `/a/changes/?q=${encodeURIComponent(query)}&n=${String(limit)}&o=CURRENT_REVISION&o=DETAILED_LABELS&o=DETAILED_ACCOUNTS`,
  )
  return (Array.isArray(rows) ? rows : []).map((row) => mapQueryRow(state, row))
}

/**
 * Post a reply to one change, or to one comment thread.
 *
 * A plain reply is a change message. A thread reply carries the comment's own
 * file and `in_reply_to`, which is how Gerrit records a Done: a thread's
 * resolution state lives on its last comment, so `unresolved: false` on the
 * new reply resolves it without rewriting the original comment.
 * @param ctx - host plugin context.
 * @param state - current settings.
 * @param entry - tracked entry.
 * @param payload - `message`, plus optional `commentId`, `file` and `unresolved`.
 * @returns nothing; failures throw.
 */
async function replyToChange(ctx, state, entry, payload) {
  const text = typeof payload?.message === 'string' ? payload.message.trim() : ''
  const commentId = typeof payload?.commentId === 'string' ? payload.commentId.trim() : ''
  // Resolving an answered thread carries no text: Gerrit stores the flag on a
  // new reply, so the review input can hold the flag alone.
  const flagOnly = text === '' && commentId !== '' && payload?.unresolved === false
  if (text === '' && !flagOnly) throw new GerritError('empty-reply', 'The reply is empty.')
  const body = { notify: 'OWNER' }
  if (commentId === '') {
    body.message = text
  } else {
    const file = typeof payload?.file === 'string' ? payload.file : ''
    if (file.trim() === '') throw new GerritError('bad-input', 'A thread reply needs the file the comment belongs to.')
    const comment = { in_reply_to: commentId }
    if (text !== '') comment.message = text
    // Gerrit inherits the parent's flag when it is omitted, which is what a
    // plain reply wants; Done sets it explicitly.
    if (payload?.unresolved === false) comment.unresolved = false
    body.comments = { [file]: [comment] }
  }
  try {
    await gerritFetch(ctx, state, `/a/changes/${String(entry.number)}/revisions/current/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (error) {
    throw replyError(error)
  }
}

/**
 * Give a rejected reply a code the panel can explain.
 * @param error - failure raised by `gerritFetch`.
 * @returns the same error, or one carrying a more specific code.
 */
function replyError(error) {
  if (!(error instanceof GerritError)) return error
  const text = String(error.message)
  if (/not found|does not exist|unknown comment|orphan/iu.test(text)) {
    return new GerritError('comment-not-found', 'That comment no longer exists on Gerrit: refresh the change and reply again.')
  }
  return error
}

/**
 * Build the RPC handler table the panel calls.
 * @param ctx - host plugin context.
 * @param state - live persisted document, mutated in place.
 * @returns endpoint name → handler.
 */
function endpoints(ctx, state) {
  /** Resolve the session's working directory. */
  const cwdOf = (sessionId) => {
    const session = ctx.sessions.get(sessionId)
    const cwd = session?.header?.cwd
    return typeof cwd === 'string' && isAbsolute(cwd) ? cwd : undefined
  }
  /** Tracked key list of one session. */
  const keysOf = (sessionId) => Object.keys(state.tracked).filter((key) => state.tracked[key].sessionId === sessionId)

  /**
   * Last "my changes" answer and the request that produced it.
   *
   * The panel polls, and four change queries every minute is noise for a
   * section the user is not clicking; the short cache keeps the section fresh
   * across an interaction while collapsing polls. A manual Refresh passes
   * `fresh` and skips the cache; it still joins a request already in flight.
   */
  let mineCache = { at: 0, value: undefined }
  let mineInFlight

  /** How long one change's unresolved-thread count is reused. */
  const UNRESOLVED_CACHE_MS = 60000

  /** Per-change unresolved counts, so a refresh is not a comment request per change. */
  const unresolvedCache = new Map()

  /**
   * Count the threads Gerrit still shows unresolved on one change.
   *
   * The panel lists changes it has not tracked, and still wants the count that
   * decides whether they need the user. A thread's resolution state lives on its
   * last reply, exactly like the tracked snapshot folds it.
   * @param number - change number.
   * @returns unresolved thread count; 0 when the comments cannot be read.
   */
  async function countUnresolvedThreads(number) {
    const comments = await gerritFetch(ctx, state, `/a/changes/${String(number)}/comments`).catch(() => null)
    const flat = []
    for (const list of Object.values(comments ?? {})) {
      for (const item of list ?? []) flat.push(item)
    }
    if (flat.length === 0) return 0
    const byId = new Map(flat.map((item) => [item.id, item]))
    const rootOf = (item) => {
      let cursor = item
      const seen = new Set()
      while (cursor.in_reply_to !== undefined && byId.has(cursor.in_reply_to) && !seen.has(cursor.id)) {
        seen.add(cursor.id)
        cursor = byId.get(cursor.in_reply_to)
      }
      return cursor
    }
    const threads = new Map()
    for (const item of flat) {
      const root = rootOf(item)
      const list = threads.get(root.id) ?? []
      list.push(item)
      threads.set(root.id, list)
    }
    let unresolved = 0
    for (const list of threads.values()) {
      const tail = list.reduce((latest, item) => ((item.updated ?? '') >= (latest.updated ?? '') ? item : latest))
      if (tail.unresolved === true) unresolved += 1
    }
    return unresolved
  }

  /** One change's unresolved count, reused for a minute. */
  async function unresolvedOf(number) {
    const hit = unresolvedCache.get(number)
    if (hit !== undefined && Date.now() - hit.at < UNRESOLVED_CACHE_MS) return hit.value
    const value = await countUnresolvedThreads(number)
    unresolvedCache.set(number, { at: Date.now(), value })
    return value
  }

  /**
   * Attach unresolved counts to the groups that decide what needs the user.
   *
   * Only "waiting on me" and "review requested" matter for the quiet reminder;
   * the other two groups would double the requests for changes the user already
   * owns. Four requests run at a time so a long review queue does not burst.
   * @param groups - the my-changes groups.
   * @returns the same groups with `unresolved` on the counted rows.
   */
  async function withUnresolved(groups) {
    const numbers = []
    for (const group of groups) {
      if (group.id !== 'attention' && group.id !== 'reviewer') continue
      for (const row of group.changes) {
        if (!numbers.includes(row.number)) numbers.push(row.number)
      }
    }
    const counts = new Map()
    const queue = numbers.slice()
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length > 0) {
        const number = queue.shift()
        counts.set(number, await unresolvedOf(number))
      }
    })
    await Promise.all(workers)
    const counted = (group) => group.id === 'attention' || group.id === 'reviewer'
    return groups.map((group) => ({
      ...group,
      changes: group.changes.map((row) => (counted(group) && counts.has(row.number)
        ? { ...row, unresolved: counts.get(row.number) }
        : row)),
    }))
  }

  /** The effective configuration, without the secret value. */
  const configValue = () => ({
    baseUrl: baseUrlOf(),
    username: usernameOf(),
    hasPassword: cfgText(settings.current.password, '').trim() !== '' || secretOf() !== '',
    reminderEnabled: reminderEnabledOf(),
    pollIntervalMs: pollIntervalMsOf(),
    revision: settings.revision,
    writable: true,
  })

  return {
    /**
     * The plugin's own configuration form. It exists because a third-party
     * Host may not expose this plugin's settings namespace, and a settings
     * section that cannot reach the namespace would render nothing.
     */
    config: async () => configValue(),

    /** Apply one atomic settings save from the plugin form. */
    'save-config': async (payload) => {
      const ops = Array.isArray(payload?.ops) ? payload.ops : []
      for (const op of ops) {
        const path = Array.isArray(op?.path) ? op.path.map(String) : []
        const field = path[0]
        const unset = op?.op === 'unset'
        const raw = op?.value
        const value = unset ? '' : typeof raw === 'string' ? raw.trim() : ''
        if (field === 'baseUrl') {
          if (value !== '') normalizeBaseUrl(value)
          settings.local.baseUrl = value
        } else if (field === 'username') {
          settings.local.username = value
        } else if (field === 'password') {
          if (unset) delete settings.local.password
          else if (value !== '') settings.local.password = op.value
        } else if (field === 'reminderEnabled') {
          if (unset) delete settings.local.reminderEnabled
          else settings.local.reminderEnabled = op?.value !== false
        } else if (field === 'pollIntervalMs') {
          if (unset) {
            delete settings.local.pollIntervalMs
          } else {
            // Milliseconds on the wire, like the DSH settings schema; the form
            // edits seconds and converts before it submits.
            const ms = Number(raw)
            const seconds = ms / 1000
            if (!Number.isInteger(ms) || (ms !== 0 && (seconds < MIN_POLL_SECONDS || seconds > MAX_POLL_SECONDS))) {
              throw new GerritError('bad-input', `Refresh interval must be 0 (off) or ${MIN_POLL_SECONDS}-${MAX_POLL_SECONDS} seconds.`)
            }
            settings.local.pollIntervalMs = ms
          }
        }
      }
      settings.revision += 1
      state.local = { ...settings.local, revision: settings.revision }
      await writeState(state)
      return configValue()
    },

    /**
     * Probe a draft connection without saving it.
     *
     * The form is filled before the user commits to it, so the probe must run
     * on the boxes, not on `settings.local`; an empty password box falls back
     * to the stored secret, which matches what Save would keep.
     */
    'test-connection': async (payload) => {
      const draftUrl = typeof payload?.baseUrl === 'string' ? payload.baseUrl.trim() : ''
      const draftUser = typeof payload?.username === 'string' ? payload.username.trim() : ''
      const draftPassword = typeof payload?.password === 'string' ? payload.password : ''
      let base
      try {
        base = normalizeBaseUrl(draftUrl !== '' ? draftUrl : baseUrlOf())
      } catch (error) {
        return { ok: false, reason: 'bad-address', message: error instanceof Error ? error.message : String(error) }
      }
      const username = draftUser !== '' ? draftUser : usernameOf()
      let password = draftPassword
      if (password === '') {
        const resolved = await ctx.credentials.resolve(CREDENTIAL_REF).catch(() => undefined)
        const configured = cfgText(settings.current.password, '')
        password = resolved !== undefined ? resolved.value : configured.trim() !== '' ? configured : secretOf()
      }
      if (username === '' || password === '') {
        return { ok: false, reason: 'no-credentials', message: '测试连接：还需要用户名和 HTTP password。' }
      }
      const authorization = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
      let response
      try {
        response = await fetch(`${base}/a/changes/?q=${encodeURIComponent('is:open')}&n=1`, {
          headers: { accept: 'application/json', authorization },
          signal: AbortSignal.timeout(10000),
        })
      } catch (error) {
        const code = error?.cause?.code ?? error?.code ?? ''
        return { ok: false, reason: 'unreachable', message: `测试连接：连不上 ${base}${code === '' ? '' : `（${code}）`}。` }
      }
      if (response.status === 401) {
        return { ok: false, reason: 'unauthorized', status: 401, message: '测试连接：认证失败（401），检查用户名或 HTTP password。' }
      }
      if (response.status === 404) {
        return { ok: false, reason: 'not-gerrit', status: 404, message: `测试连接：地址可达，但 ${base}/a/ 返回 404——可能不是 Gerrit 的 HTTP 前端。` }
      }
      if (!response.ok) {
        return { ok: false, reason: 'http', status: response.status, message: `测试连接：服务器返回 HTTP ${response.status}。` }
      }
      const text = await response.text().catch(() => '')
      let changes
      try {
        changes = JSON.parse(stripMagic(text))
      } catch {
        return { ok: false, reason: 'not-json', status: response.status, message: '测试连接：返回内容不是 Gerrit 的 JSON，请确认地址。' }
      }
      if (!Array.isArray(changes)) {
        return { ok: false, reason: 'not-json', status: response.status, message: '测试连接：返回内容不是 Gerrit 的 change 列表。' }
      }
      return { ok: true, reason: 'ok', status: response.status, message: `测试连接：连接成功，账号 ${username} 可读 change。` }
    },

    /**
     * The one-time connection facts the panel needs: whether the address and
     * user are configured, whether a secret exists, and the presentation knobs
     * (bot authors, poll cadence, reminder switch) that live in DSH settings.
     */
    connection: async () => {
      const credential = await ctx.credentials.describe(CREDENTIAL_REF).catch(() => ({ configured: false }))
      const hasSecret = credential.configured === true || cfgText(settings.current.password, '').trim() !== '' || secretOf() !== ''
      let base = ''
      try {
        base = baseUrlOf()
      } catch {
        base = ''
      }
      const configured = base !== '' && usernameOf() !== ''
      return {
        configured,
        baseUrl: base,
        username: configured ? usernameOf() : '',
        canResolve: configured && hasSecret,
        reminderEnabled: reminderEnabledOf(),
        botAuthors: cfgValue(settings.current.botAuthors, []),
        pollIntervalMs: pollIntervalMsOf(),
      }
    },

    /** Everything tracked in one session, refreshed from Gerrit. */
    overview: async (payload) => {
      const sessionId = String(payload?.sessionId ?? '')
      const keys = keysOf(sessionId)
      const changes = []
      for (const key of keys) {
        try {
          changes.push(await snapshotOf(ctx, state, key, { withDetail: payload?.detail === true }))
        } catch (error) {
          changes.push({
            key,
            number: state.tracked[key].number,
            project: state.tracked[key].project,
            subject: state.tracked[key].subject ?? '',
            error: error instanceof GerritError ? error.message : String(error.message),
            errorCode: error instanceof GerritError ? error.code : 'unknown',
          })
        }
      }
      return { changes }
    },

    /** One change with comments, votes and checks. */
    detail: async (payload) => snapshotOf(ctx, state, String(payload?.key ?? ''), { withDetail: true }),

    /** One change's review comments, whether or not this Session tracks it. */
    comments: async (payload) => {
      const number = Number(payload?.number)
      if (!Number.isInteger(number) || number <= 0) throw new GerritError('bad-input', 'A change number is required.')
      return snapshotOf(ctx, state, undefined, { number, withDetail: true })
    },

    /** The change's patch text, capped for rendering. */
    diff: async (payload) => {
      const key = String(payload?.key ?? '')
      const entry = state.tracked[key]
      if (entry === undefined) throw new GerritError('not-tracked', `change ${key} is not tracked`)
      const detail = await gerritFetch(ctx, state, `/a/changes/${String(entry.number)}/detail?o=CURRENT_REVISION`)
      const current = detail.revisions?.[detail.current_revision]
      if (current === undefined) throw new GerritError('no-revision', 'This change has no patch set that can be read.')
      const text = await patchText(ctx, state, detail._number, current.commit)
      const capped = capDiff(text, cfgValue(settings.current.diffLimitLines, CONFIG_DEFAULTS.diffLimitLines))
      return { ...capped, patchSet: current._number }
    },

    /** Start tracking a change from pasted text. */
    track: async (payload) => {
      const sessionId = String(payload?.sessionId ?? '')
      const input = String(payload?.input ?? '')
      if (baseUrlOf() === '') throw new GerritError('not-configured', 'Configure the Gerrit address and username under Settings → Gerrit Review first.')
      const number = await resolveChangeNumber(ctx, state, input)
      const detail = await gerritFetch(ctx, state, `/a/changes/${String(number)}/detail?o=CURRENT_REVISION`)
      const host = hostOf(baseUrlOf())
      const key = refKey(host, detail.project, detail._number)
      state.tracked[key] = {
        sessionId,
        number: detail._number,
        project: detail.project,
        subject: detail.subject,
        trackedAt: new Date().toISOString(),
      }
      await writeState(state)
      return snapshotOf(ctx, state, key)
    },

    /**
     * Search Gerrit for changes and report them (not tracked, just listed).
     *
     * The panel's search box writes the query the user types; an empty box falls
     * back to the configured `defaultQuery`, so opening search on a fresh install
     * shows that account's open changes instead of an error.
     */
    query: async (payload) => {
      const typed = typeof payload?.query === 'string' ? payload.query.trim() : ''
      const query = typed === '' ? cfgText(settings.current.defaultQuery, CONFIG_DEFAULTS.defaultQuery) : typed
      return { query, changes: await queryChanges(ctx, state, query, QUERY_LIMIT) }
    },

    /**
     * The changes the signed-in account is actually involved in.
     *
     * This is the panel's "my changes" section: the same four scopes the Gerrit
     * web UI groups under its own menu. Every scope is fetched separately so one
     * unsupported operator (an older Gerrit without the attention set) costs
     * only that group, and a change appearing twice is listed once.
     * @param payload - `fresh` bypasses the short cache.
     * @returns `{ groups: [{ id, query, changes, error? }] }`.
     */
    myChanges: async (payload) => {
      const fresh = payload?.fresh === true
      if (!fresh && mineCache.value !== undefined && Date.now() - mineCache.at < MINE_CACHE_MS) {
        return payload?.detail === true ? { groups: await withUnresolved(mineCache.value.groups) } : mineCache.value
      }
      if (mineInFlight !== undefined) return mineInFlight
      mineInFlight = (async () => {
        const results = await Promise.all(MINE_GROUPS.map(async (group) => {
          try {
            return { id: group.id, query: group.query, changes: await queryChanges(ctx, state, group.query, MINE_LIMIT) }
          } catch (error) {
            return {
              id: group.id,
              query: group.query,
              changes: [],
              error: error instanceof GerritError ? error.message : String(error.message),
            }
          }
        }))
        const seen = new Set()
        const groups = results.map((group) => {
          const changes = group.changes.filter((row) => {
            if (seen.has(row.number)) return false
            seen.add(row.number)
            return true
          })
          return { ...group, changes }
        })
        mineCache = { at: Date.now(), value: { groups } }
        return mineCache.value
      })()
      let value
      try {
        value = await mineInFlight
      } finally {
        mineInFlight = undefined
      }
      return payload?.detail === true ? { groups: await withUnresolved(value.groups) } : value
    },

    /** Stop tracking one change in this session. */
    untrack: async (payload) => {
      const key = String(payload?.key ?? '')
      delete state.tracked[key]
      await writeState(state)
      return { removed: key }
    },

    /** Resolve the selected threads on Gerrit. */
    resolve: async (payload) => {
      const key = String(payload?.key ?? '')
      const entry = state.tracked[key]
      if (entry === undefined) throw new GerritError('not-tracked', `change ${key} is not tracked`)
      return resolveThreads(ctx, state, entry, payload)
    },

    /** Reply to the change. */
    reply: async (payload) => {
      const key = String(payload?.key ?? '')
      const entry = state.tracked[key]
      if (entry === undefined) throw new GerritError('not-tracked', `change ${key} is not tracked`)
      await replyToChange(ctx, state, entry, payload)
      return { posted: true }
    },

    /**
     * Write the handoff to a file when the composer cannot take it.
     *
     * The primary path inserts the quotes into the composer. When that is
     * unavailable (no conversation service, or a locked input phase) the work
     * would otherwise be lost, so it lands here instead and the panel shows the
     * path. Written under the session repository's `.scratch/`, which is the
     * convention the rest of this workspace uses for agent handoff notes.
     */
    writeHandoff: async (payload) => {
      const cwd = cwdOf(String(payload?.sessionId ?? ''))
      if (cwd === undefined) throw new GerritError('no-cwd', 'This session has no working directory, so there is nowhere to write the handoff.')
      const root = cwd
      const digest = String(payload?.key ?? '').replace(/[^0-9]/gu, '') || 'unknown'
      const text = typeof payload?.text === 'string' ? payload.text : ''
      if (text.trim() === '') throw new GerritError('bad-input', 'There is nothing to write.')
      const directory = join(root, '.scratch')
      await mkdir(directory, { recursive: true })
      const path = join(directory, `gerrit-review-${digest}.md`)
      await writeFile(path, `${text}\n`, 'utf8')
      return { path }
    },

  }
}

/**
 * Normalize a user-entered base URL (drop trailing slashes, require http/https).
 * @param value - raw text.
 * @returns the canonical base URL.
 */
function normalizeBaseUrl(value) {
  const text = value.trim().replace(/\/+$/u, '')
  if (!/^https?:\/\//iu.test(text)) throw new GerritError('bad-input', 'The Gerrit address must start with http:// or https://.')
  return text
}

/**
 * Extract the host authority from a base URL.
 * @param baseUrl - canonical base URL.
 * @returns the host (with port when present).
 */
function hostOf(baseUrl) {
  try {
    return new URL(baseUrl).host
  } catch {
    return baseUrl
  }
}

/**
 * Write one JSON response.
 * @param res - server response.
 * @param status - HTTP status.
 * @param body - JSON-serializable body.
 */
function writeJson(res, status, body) {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', String(Buffer.byteLength(text)))
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

/** Largest request body the panel may post, in bytes. */
const MAX_BODY_BYTES = 4 * 1024 * 1024

/**
 * Read and parse one JSON request body.
 * @param req - incoming request.
 * @returns the parsed value.
 */
async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw new GerritError('bad-input', 'The request body is too large.')
    chunks.push(chunk)
  }
  if (total === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new GerritError('bad-input', 'The request body is not valid JSON.')
  }
}

/**
 * Run one endpoint and wrap its outcome in the envelope the client expects.
 * @param table - endpoint handlers.
 * @param endpoint - requested endpoint name.
 * @param payload - parsed request body.
 * @returns the response envelope.
 */
async function dispatch(table, endpoint, payload) {
  const handler = Object.hasOwn(table, endpoint) ? table[endpoint] : undefined
  if (typeof handler !== 'function') {
    return { ok: false, error: { code: 'not-found', message: `unknown endpoint "${endpoint}"`, details: {} } }
  }
  try {
    return { ok: true, value: await handler(payload) }
  } catch (error) {
    const code = error instanceof GerritError ? error.code : 'internal'
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: { code, message, details: {} } }
  }
}

/**
 * Serve the panel's API on the plugin's own HTTP route.
 *
 * A Connection RPC channel is deliberately not used: `connection.rpc.handle()`
 * installs its route through the CONNECTION service's own fiber
 * (`HostConnectionService.get rpc` captures `this.ctx`, not the caller's), so
 * registering one throws `cannot get property "webServer" without inject` from
 * inside client-connection itself, where no plugin can fix it. A plain web route
 * on this plugin's fiber has no such dependency. Current DSH webservers admit
 * named routes as authenticated by default and enforce the Host/Origin fence
 * themselves; DSH 0.3 removed the older `connection.requestRejection` hook, so
 * only call it when an older Host still provides it.
 *
 * @param ctx - host plugin context, already carrying `webServer` and `connection`.
 * @param state - live persisted document.
 * @returns the disposer removing the route.
 */
function mountRpc(ctx, state) {
  const table = endpoints(ctx, state)
  const prefix = `${API_ROUTE}/`
  return ctx.webServer.register({
    kind: 'prefix',
    path: API_ROUTE,
    async handler(req, res) {
      const rejection = typeof ctx.connection.requestRejection === 'function'
        ? ctx.connection.requestRejection(req)
        : undefined
      if (rejection !== undefined) {
        res.statusCode = rejection
        res.end()
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'bad-input', message: 'POST only', details: {} } })
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      const endpoint = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : ''
      let payload
      try {
        payload = await readJsonBody(req)
      } catch (error) {
        writeJson(res, 400, { ok: false, error: { code: 'bad-input', message: String(error.message), details: {} } })
        return
      }
      writeJson(res, 200, await dispatch(table, endpoint, payload))
    },
  })
}

/**
 * Offer the change's review comments to the agent as a tool.
 * @param ctx - host plugin context.
 * @param state - live persisted document.
 */
function mountTools(ctx, state) {
  return ctx.tools.register({
    name: 'gerrit_review',
    description: 'Read one tracked Gerrit change: its review comments (with the unresolved flag), the current votes and the check states. Use it when the user hands you review comments and you need the surrounding context, or to confirm a fix landed on the right line.',
    parameters: {
      type: 'object',
      properties: {
        change: {
          type: 'string',
          description: 'The Gerrit change number, a change URL, a `Change-Id` (`I...`), or the ref key the panel shows (`gerrit:<host>/<project>#<number>`).',
        },
        unresolvedOnly: {
          type: 'boolean',
          description: 'Only return comments Gerrit still marks unresolved. Default false.',
        },
      },
      required: ['change'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          change: { type: 'string', description: 'The change number.' },
          subject: { type: 'string', description: 'The change subject.' },
          url: { type: 'string', description: 'Browser URL of the change.' },
          comments: {
            type: 'array',
            description: 'Review comments, oldest first.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                file: { type: 'string', description: 'File path.' },
                line: { type: 'integer', description: 'Line number, when the comment is inline.' },
                author: { type: 'string', description: 'Comment author.' },
                unresolved: { type: 'boolean', description: 'Whether Gerrit still shows the thread unresolved.' },
                message: { type: 'string', description: 'Comment text.' },
              },
              required: ['file', 'author', 'unresolved', 'message'],
            },
          },
        },
        required: ['change', 'subject', 'url', 'comments'],
      },
      render: (_args, value) => [{ type: 'text', text: renderReview(value) }],
    },
    async execute(args) {
      const request = args !== null && typeof args === 'object' ? args : {}
      const key = typeof request.change === 'string' ? request.change : ''
      const entry = Object.hasOwn(state.tracked, key)
        ? state.tracked[key]
        : Object.values(state.tracked).find((candidate) => String(candidate.number) === key.replace(/^#/u, ''))
      const number = entry === undefined ? await resolveChangeNumber(ctx, state, key) : entry.number
      const onlyUnresolved = request.unresolvedOnly === true
      const detail = await gerritFetch(ctx, state, `/a/changes/${String(number)}/detail?o=CURRENT_REVISION`)
      const current = detail.revisions?.[detail.current_revision]
      const comments = await gerritFetch(ctx, state, `/a/changes/${String(number)}/comments`).catch(() => ({}))
      const flat = []
      for (const [file, list] of Object.entries(comments ?? {})) {
        for (const item of list ?? []) {
          if (onlyUnresolved && item.unresolved !== true) continue
          /** One comment as the declared output shape; `line` is omitted for a file-level note. */
          const comment = {
            file,
            author: item.author?.name ?? item.author?.username ?? '',
            unresolved: item.unresolved === true,
            message: item.message ?? '',
          }
          if (typeof item.line === 'number') comment.line = item.line
          flat.push(comment)
        }
      }
      return {
        change: String(number),
        subject: detail.subject ?? '',
        url: changeUrl(detail.project, detail._number, current?._number),
        comments: flat,
      }
    },
  })
}

/**
 * Render the tool result as compact markdown.
 * @param value - the structured result.
 * @returns one text block.
 */
function renderReview(value) {
  const lines = [`Gerrit change ${value.change}: ${value.subject}`, value.url, '']
  if (value.comments.length === 0) {
    lines.push('No review comments.')
    return lines.join('\n')
  }
  for (const comment of value.comments) {
    const where = comment.line === undefined ? comment.file : `${comment.file}:${String(comment.line)}`
    const flag = comment.unresolved ? 'unresolved' : 'resolved'
    lines.push(`- ${where} — ${comment.author} (${flag})`)
    for (const textLine of comment.message.split('\n')) lines.push(`  ${textLine}`)
  }
  return lines.join('\n')
}

/**
 * Plugin entry point.
 * @param ctx - host plugin context.
 * @param config - resolved Config.
 */
export async function apply(ctx, config) {
  const state = await readState()
  settings.current = config ?? CONFIG_DEFAULTS
  settings.local = state.local ?? {}
  settings.revision = Number.isInteger(settings.local.revision) ? settings.local.revision : 1
  // A document written against another Gerrit carries keys that match nothing;
  // re-key once here so the panel never shows rows that cannot resolve. A
  // malformed address is not fatal: the settings form validates it before a
  // save, and an empty one simply keeps the stored keys.
  let rehosted = false
  try {
    rehosted = rehostTracked(state)
  } catch {
    rehosted = false
  }
  if (rehosted) await writeState(state).catch(() => undefined)
  /**
   * Mount everything on a child fiber that declares both services it reads.
   *
   * A profile patch entry does not relay the module's `inject` list to the entry
   * fiber (`Inject.resolve(fiber.entry.options.inject, fiber.inject)` in
   * cordis-plugin-loader), so the dependency is declared where it is actually
   * read instead of relying on the export.
   */
  ctx.inject(['connection', 'webServer'], (apiCtx) => {
    apiCtx.effect(() => mountRpc(apiCtx, state), 'dsh-gerrit-review: api route')
    apiCtx.inject(['tools'], (toolsCtx) => {
      toolsCtx.effect(() => mountTools(toolsCtx, state), 'dsh-gerrit-review: review tool')
    })
  })
  // Let this fiber become active before asking the settings service to write
  // the profile; the import is a no-op on Hosts without that service.
  ctx.effect(() => {
    const timer = setTimeout(() => { void migrateLegacySettings(ctx, state) }, 0)
    return () => clearTimeout(timer)
  }, 'dsh-gerrit-review: import legacy settings')
}

/**
 * Live configuration handed to the endpoint table; a module-level cell keeps the
 * RPC handlers free of a closure over `apply`'s argument. `local` is the
 * plugin-owned store from releases before DSH served configForms. It remains a
 * fallback for older Hosts and until its values have been imported into the
 * active DSH profile.
 */
const settings = { current: CONFIG_DEFAULTS, local: {}, revision: 1 }

/** Row id of this plugin's profile entry; DSH namespaces are keyed by that id. */
const SETTINGS_ENTRY = 'gerrit-review'

/** Serializes the one-time legacy import when a hot reload overlaps it. */
const legacyMigration = { running: false }

/**
 * Read one configuration value. The DSH settings form hands volatile references
 * (`{ get() }`) because the field is live; a profile read at load time and the
 * defaults above hand bare values. Both may be absent.
 * @param value - config field value or volatile reference.
 * @param fallback - value used when nothing was set.
 * @returns the current value.
 */
function cfgValue(value, fallback) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try {
      const snapshot = value.get()
      return snapshot === undefined || snapshot === null ? fallback : snapshot
    } catch {
      return fallback
    }
  }
  return value === undefined || value === null ? fallback : value
}

/**
 * Read one string configuration value.
 * @param value - config field value or volatile reference.
 * @param fallback - value used when nothing was set.
 * @returns the current string.
 */
function cfgText(value, fallback) {
  const raw = cfgValue(value, fallback)
  return typeof raw === 'string' ? raw : fallback
}

/**
 * Whether unresolved-comment reminders are on. A native `false` is always
 * respected; until the legacy values are imported, a stored `false` there
 * still turns reminders off when the native field is only its default.
 * @returns whether reminders are enabled.
 */
function reminderEnabledOf() {
  const native = cfgValue(settings.current.reminderEnabled, true) !== false
  return native && cfgValue(settings.local.reminderEnabled, true) !== false
}

/**
 * The panel's automatic refresh cadence in milliseconds. Normal native saves
 * take effect immediately; the legacy value is considered only while the native
 * field still has its schema default.
 * @returns the refresh interval.
 */
function pollIntervalMsOf() {
  const native = cfgValue(settings.current.pollIntervalMs, CONFIG_DEFAULTS.pollIntervalMs)
  if (native !== CONFIG_DEFAULTS.pollIntervalMs) return native
  return cfgValue(settings.local.pollIntervalMs, native)
}

/**
 * The configured Gerrit base URL, normalized.
 * @returns the canonical URL, or an empty string when unconfigured.
 */
function baseUrlOf() {
  const native = cfgText(settings.current.baseUrl, '').trim()
  const raw = (native !== '' ? native : cfgText(settings.local.baseUrl, '')).trim()
  return raw === '' ? '' : normalizeBaseUrl(raw)
}

/**
 * The configured Gerrit username.
 * @returns the trimmed username, or an empty string when unconfigured.
 */
function usernameOf() {
  const native = cfgText(settings.current.username, '').trim()
  return (native !== '' ? native : cfgText(settings.local.username, '')).trim()
}

/**
 * The password typed into the plugin's own fallback form, if any.
 *
 * This is the old write path for Hosts without configForms. Its value lives
 * beside the tracked list only until imported into the DSH profile.
 * @returns the stored password, or an empty string.
 */
function secretOf() {
  return cfgText(settings.local.password, '').trim()
}

/**
 * Fields to carry from the plugin-owned document into the native configuration.
 *
 * Only fields that the native config has not already set are proposed, so a
 * value saved through DSH is never replaced by the older copy.
 * @returns a partial native config section; empty when nothing needs importing.
 */
function legacySettingsPatch() {
  const local = settings.local
  const patch = {}
  const baseUrl = cfgText(local.baseUrl, '').trim()
  if (cfgText(settings.current.baseUrl, '').trim() === '' && baseUrl !== '') patch.baseUrl = baseUrl
  const username = cfgText(local.username, '').trim()
  if (cfgText(settings.current.username, '').trim() === '' && username !== '') patch.username = username
  const password = cfgValue(local.password, '')
  if (cfgText(settings.current.password, '').trim() === '' && typeof password === 'string' && password.trim() !== '') patch.password = password
  if (cfgValue(settings.current.reminderEnabled, true) === true && cfgValue(local.reminderEnabled, undefined) === false) patch.reminderEnabled = false
  if (cfgValue(settings.current.pollIntervalMs, CONFIG_DEFAULTS.pollIntervalMs) === CONFIG_DEFAULTS.pollIntervalMs) {
    const ms = cfgValue(local.pollIntervalMs, undefined)
    const seconds = typeof ms === 'number' ? ms / 1000 : NaN
    if (Number.isInteger(ms) && (ms === 0 || (Number.isInteger(seconds) && seconds >= MIN_POLL_SECONDS && seconds <= MAX_POLL_SECONDS)) && ms !== CONFIG_DEFAULTS.pollIntervalMs) {
      patch.pollIntervalMs = ms
    }
  }
  return patch
}

/**
 * Move the settings saved by older releases into the active DSH profile.
 *
 * DSH validates and persists them through its normal config editor, so the
 * live references update and the native Settings form shows them. The legacy
 * copy is removed only after that write succeeds; an unavailable service or a
 * refused write leaves it in place for the fallback path. No logs include the
 * values (the old document may contain a password).
 * @param ctx - host plugin context, used to locate the optional settings service.
 * @param state - live persisted document holding the legacy copy.
 * @returns nothing.
 */
async function migrateLegacySettings(ctx, state) {
  if (legacyMigration.running) return
  const patch = legacySettingsPatch()
  if (Object.keys(patch).length === 0) return
  const service = ctx.get('settings')
  if (service === undefined || typeof service.describe !== 'function' || typeof service.update !== 'function') return
  legacyMigration.running = true
  try {
    const descriptor = service.describe().find(row => row.ns === SETTINGS_ENTRY)
    if (descriptor === undefined) return
    await service.update(SETTINGS_ENTRY, patch, descriptor.revision)
    settings.local = {}
    state.local = {}
    await writeState(state)
    ctx.logger?.info?.('dsh-gerrit-review: imported saved connection settings into the DSH profile')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    ctx.logger?.warn?.(`dsh-gerrit-review: kept the plugin-owned settings; native import was refused: ${reason}`)
  } finally {
    legacyMigration.running = false
  }
}
