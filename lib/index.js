/**
 * Host half of dsh-gerrit-review.
 *
 * Responsibilities:
 * - Talk to Gerrit over its authenticated REST API (HTTP password, Basic auth).
 * - Keep the list of changes tracked per session, plus the connection settings,
 *   in a small JSON document under the DSH home.
 * - Expose everything to the sidebar panel through one HTTP route (`/gerrit-review`).
 * - Run local git commands for the "local changes" view and for worktrees.
 * - Offer the review comments to the agent as a tool.
 *
 * The Client half (`./client.js`) owns all rendering; this module never touches
 * the DOM.
 */

import { spawn } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'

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

/** The one persisted document: connection settings and the per-session tracked list. */
const STATE_PATH = join(homedir(), '.dsh', 'gerrit-review', 'state.json')

/** Gerrit caps inline patch size itself; this is the render cap the panel promised. */

/** NUL byte, the separator `git` uses between `-z` records. */
const NUL = '\u0000'
const ABSOLUTE_DIFF_LINE_CAP = 20000

/** Defaults for every option, and the shape the endpoint table reads. */
const CONFIG_DEFAULTS = {
  baseUrl: '',
  username: '',
  defaultQuery: 'is:open',
  botAuthors: [],
  diffLimitLines: 2000,
  resolveMessage: '',
  pollIntervalMs: 60000,
}

/** While the panel is open it repaints at this cadence; zero or less disables polling. */
const MIN_POLL_MS = 60000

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
 * Plugin configuration, in the Standard Schema form Cordis validates.
 *
 * Hand-written on purpose: a directory-installed plugin resolves imports from
 * its own realpath, where the Host's `@deepseek-ai/*` packages are invisible, so
 * a schema library cannot be imported here. Cordis only ever calls
 * `Config['~standard'].validate()`, which this supplies.
 *
 * Values are repaired rather than rejected: a typo in the profile must never
 * stop the panel from loading.
 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-gerrit-review',
    /**
     * Merge the configuration over the defaults.
     * @param candidate - raw configuration from the profile, of unknown shape.
     * @returns the normalized configuration.
     */
    validate(candidate) {
      const input = candidate !== null && typeof candidate === 'object' ? candidate : {}
      /** Read a string option, falling back to its default on any other type. */
      const text = key => (typeof input[key] === 'string' ? input[key] : CONFIG_DEFAULTS[key])
      const rawLimit = Number(input.diffLimitLines)
      const rawPoll = Number(input.pollIntervalMs)
      const rawBots = Array.isArray(input.botAuthors) ? input.botAuthors : CONFIG_DEFAULTS.botAuthors
      return {
        value: {
          /** Gerrit HTTP base URL, e.g. `http://gerrit.example.com:8088`. Blank until configured in the panel. */
          baseUrl: text('baseUrl'),
          /** Gerrit username the HTTP password belongs to. */
          username: text('username'),
          /** Query the panel's search box starts from. */
          defaultQuery: text('defaultQuery'),
          /** Accounts treated as automated reviewers: matched against Gerrit username, e-mail and display name. */
          botAuthors: rawBots
            .filter(entry => typeof entry === 'string')
            .map(entry => entry.trim())
            .filter(entry => entry !== ''),
          /** Line cap for one rendered patch. */
          diffLimitLines: Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : CONFIG_DEFAULTS.diffLimitLines,
          /** Message posted when the panel resolves threads. */
          resolveMessage: text('resolveMessage'),
          /**
           * How often the open panel repaints itself. Floored at
           * MIN_POLL_MS because every tick costs one Gerrit round trip per
           * tracked change; zero or less turns automatic refresh off and the
           * panel keeps only its manual Refresh button.
           */
          pollIntervalMs: Number.isFinite(rawPoll)
            ? (rawPoll <= 0 ? 0 : Math.max(MIN_POLL_MS, Math.floor(rawPoll)))
            : CONFIG_DEFAULTS.pollIntervalMs,
        },
      }
    },
  },
}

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
    return {
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      username: typeof parsed.username === 'string' ? parsed.username : '',
      tracked: parsed.tracked !== null && typeof parsed.tracked === 'object' ? parsed.tracked : {},
      worktrees: parsed.worktrees !== null && typeof parsed.worktrees === 'object' ? parsed.worktrees : {},
    }
  } catch {
    return { baseUrl: '', username: '', tracked: {}, worktrees: {} }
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
  if (state.baseUrl.trim() === '') return false
  const host = hostOf(state.baseUrl)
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
  const temporary = `${STATE_PATH}.tmp`
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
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
 * Spawn one git command and collect its output.
 *
 * Every invocation is pinned to machine-readable flags so parsing never depends
 * on the user's colour or quoting configuration.
 * @param argv - git arguments after the global flags.
 * @param cwd - directory the command runs in.
 * @param timeoutMs - hard deadline.
 * @returns exit code plus captured streams.
 */
function runGit(argv, cwd, timeoutMs = 30000) {
  return new Promise((resolvePromise) => {
    const child = spawn(
      'git',
      ['-C', cwd, '--no-pager', '-c', 'color.ui=false', '-c', 'core.quotePath=false', ...argv],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    )
    const out = []
    const err = []
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) child.kill()
    }, timeoutMs)
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => {
      settled = true
      clearTimeout(timer)
      resolvePromise({ code: -1, stdout: '', stderr: String(error.message) })
    })
    child.on('close', (code) => {
      settled = true
      clearTimeout(timer)
      resolvePromise({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
  })
}

/**
 * Resolve the repository root of a directory.
 * @param cwd - any directory inside a checkout.
 * @returns the absolute root, or undefined when it is not a checkout.
 */
async function repoRoot(cwd) {
  const result = await runGit(['rev-parse', '--show-toplevel'], cwd, 10000)
  if (result.code !== 0) return undefined
  const root = result.stdout.trim()
  return root === '' ? undefined : resolvePath(root)
}

/**
 * Parse `git status --porcelain=v1 -z` output into file entries.
 * @param text - NUL-framed porcelain.
 * @returns one entry per changed path.
 */
function parsePorcelain(text) {
  const entries = []
  const records = text.split(NUL)
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    if (record.length < 4) continue
    const indexStatus = record[0]
    const worktreeStatus = record[1]
    const path = record.slice(3)
    // Under `-z`, a rename or copy carries its ORIGINAL path as the NEXT record,
    // so that record is consumed here instead of being read as a status line.
    const renamed = indexStatus === 'R' || indexStatus === 'C' || worktreeStatus === 'R' || worktreeStatus === 'C'
    const origin = renamed ? records[index + 1] : undefined
    if (origin !== undefined) index += 1
    const status = `${indexStatus}${worktreeStatus}`.trim() === '' ? '??' : `${indexStatus}${worktreeStatus}`
    entries.push(origin === undefined ? { status, path } : { status, path, from: origin })
  }
  return entries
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
  const entry = state.tracked[key]
  if (entry === undefined) throw new GerritError('not-tracked', `change ${key} is not tracked in this session`)
  const detail = await gerritFetch(ctx, state, `/a/changes/${String(entry.number)}/detail?o=LABELS&o=DETAILED_LABELS&o=CURRENT_REVISION&o=CURRENT_COMMIT&o=MESSAGES&o=CHECK`)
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
    url: changeUrl(state, detail.project, detail._number, current?._number),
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
function changeUrl(state, project, number, patchSet) {
  const base = state.baseUrl.replace(/\/+$/u, '')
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
  if (state.baseUrl.trim() === '') {
    throw new GerritError('not-configured', 'The Gerrit address is not configured yet: fill in the HTTP address and the username in the panel, then retry.')
  }
  const headers = { accept: 'application/json', ...(init.headers ?? {}) }
  const resolved = await ctx.credentials.resolve(CREDENTIAL_REF).catch(() => undefined)
  if (resolved !== undefined) {
    const token = Buffer.from(`${state.username}:${resolved.value}`, 'utf8').toString('base64')
    headers.authorization = `Basic ${token}`
  }
  const url = `${state.baseUrl.replace(/\/+$/u, '')}${path}`
  const control = new AbortController()
  const timer = setTimeout(() => control.abort(), 25000)
  try {
    const response = await fetch(url, { ...init, headers, signal: control.signal })
    const text = await response.text()
    const body = stripMagic(text)
    if (!response.ok) {
      const hint = response.status === 401 || response.status === 403
        ? 'The credentials are missing or rejected: fill in the Gerrit username and HTTP password again in the panel.'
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
 * Read the local working tree of the session's repository.
 * @param cwd - session working directory.
 * @returns changed files plus the unstaged diff summary.
 */
async function localChangesOf(cwd) {
  if (cwd === undefined) throw new GerritError('no-cwd', 'This session has no working directory.')
  const root = await repoRoot(cwd)
  if (root === undefined) throw new GerritError('not-a-repo', 'The session directory is not inside a git repository.')
  const [status, stat, branch] = await Promise.all([
    runGit(['status', '--porcelain=v1', '-z'], root),
    runGit(['diff', '--numstat'], root),
    runGit(['rev-parse', '--abbrev-ref', 'HEAD'], root),
  ])
  if (status.code !== 0) throw new GerritError('git', status.stderr.trim() || 'git status failed')
  const diff = await runGit(['diff'], root)
  const capped = capDiff(diff.code === 0 ? diff.stdout : '', settings.current.diffLimitLines ?? 2000)
  return {
    root,
    branch: branch.code === 0 ? branch.stdout.trim() : '',
    files: parsePorcelain(status.stdout),
    stats: stat.code === 0 ? parseNumstat(stat.stdout) : [],
    diff: capped.text,
    truncated: capped.truncated,
    totalLines: capped.totalLines,
  }
}

/**
 * List the worktrees git knows about for a repository.
 * @param root - repository root.
 * @returns one entry per worktree.
 */
async function listWorktrees(root) {
  const result = await runGit(['worktree', 'list', '--porcelain'], root)
  if (result.code !== 0) return []
  const entries = []
  let current = {}
  for (const line of result.stdout.split('\n')) {
    if (line.trim() === '') {
      if (current.path !== undefined) entries.push(current)
      current = {}
      continue
    }
    const [field, ...rest] = line.split(' ')
    const value = rest.join(' ')
    if (field === 'worktree') current.path = value
    else if (field === 'branch') current.branch = value.replace('refs/heads/', '')
    else if (field === 'HEAD') current.head = value
    else if (field === 'detached') current.detached = true
  }
  if (current.path !== undefined) entries.push(current)
  return entries
}

/**
 * Create an isolated worktree for one change and apply its patch into it.
 *
 * The patch comes from the REST API, so this works without SSH keys: the new
 * tree is detached at the repository's current `HEAD` and then receives the
 * change's diff. The caller owns the directory afterwards; nothing here deletes
 * it.
 * @param ctx - host plugin context.
 * @param state - current settings.
 * @param cwd - session working directory.
 * @param key - tracked change key.
 * @returns the created worktree facts.
 */
async function createWorktree(ctx, state, cwd, key) {
  const entry = state.tracked[key]
  if (entry === undefined) throw new GerritError('not-tracked', `change ${key} is not tracked`)
  const root = await repoRoot(cwd)
  if (root === undefined) throw new GerritError('not-a-repo', 'The session directory is not inside a git repository.')
  const detail = await gerritFetch(ctx, state, `/a/changes/${String(entry.number)}/detail?o=CURRENT_REVISION`)
  const current = detail.revisions?.[detail.current_revision]
  if (current === undefined) throw new GerritError('no-revision', 'This change has no patch set that can be read.')
  const repoName = root.split(/[\\/]/u).pop() ?? 'repo'
  const target = join(dirname(root), `${repoName}-cl${String(detail._number)}`)
  const branch = `review/cl${String(detail._number)}/ps${String(current._number)}`
  // `-b` and `--detach` are mutually exclusive in git, so the branch is created new.
  // A branch left over from an earlier attempt is reused instead of failing.
  const created = await runGit(['worktree', 'add', '-b', branch, target, 'HEAD'], root, 60000)
  if (created.code !== 0) {
    if (/already exists/iu.test(created.stderr)) {
      const reused = await runGit(['worktree', 'add', target, branch], root, 60000)
      if (reused.code !== 0 && !/already checked out|already exists/iu.test(reused.stderr)) {
        throw new GerritError('worktree', reused.stderr.trim() || 'git worktree add failed')
      }
    } else if (!/already checked out/iu.test(created.stderr)) {
      throw new GerritError('worktree', created.stderr.trim() || 'git worktree add failed')
    }
  }
  const patch = await patchText(ctx, state, detail._number, current.commit)
  let applied = false
  if (patch.trim() !== '') {
    const patchFile = join(target, '.dsh-gerrit-review.patch')
    await writeFile(patchFile, patch, 'utf8')
    const appliedResult = await runGit(['apply', '--3way', patchFile], target, 60000)
    await runGit(['clean', '-f', '--', '.dsh-gerrit-review.patch'], target, 10000)
    applied = appliedResult.code === 0
    if (!applied) {
      throw new GerritError('apply', `The worktree exists but the patch did not apply: ${appliedResult.stderr.trim().slice(0, 400)}`)
    }
  }
  state.worktrees[key] = { path: target, branch, patchSet: current._number, createdAt: new Date().toISOString() }
  await writeState(state)
  return { path: target, branch, applied, patchSet: current._number }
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
    url: changeUrl(state, row.project, row._number),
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
    `/a/changes/?q=${encodeURIComponent(query)}&n=${String(limit)}&o=CURRENT_REVISION&o=DETAILED_LABELS`,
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
  if (text === '') throw new GerritError('empty-reply', 'The reply is empty.')
  const commentId = typeof payload?.commentId === 'string' ? payload.commentId.trim() : ''
  const body = { notify: 'OWNER' }
  if (commentId === '') {
    body.message = text
  } else {
    const file = typeof payload?.file === 'string' ? payload.file : ''
    if (file.trim() === '') throw new GerritError('bad-input', 'A thread reply needs the file the comment belongs to.')
    const comment = { in_reply_to: commentId, message: text }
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

  return {
    /** Settings the panel needs before any change call. */
    settings: async () => ({
      baseUrl: state.baseUrl,
      username: state.username,
      credentialRef: CREDENTIAL_REF,
      botAuthors: settings.current.botAuthors ?? [],
      defaultQuery: settings.current.defaultQuery ?? CONFIG_DEFAULTS.defaultQuery,
      resolveMessage: settings.current.resolveMessage ?? '',
      diffLimitLines: settings.current.diffLimitLines ?? CONFIG_DEFAULTS.diffLimitLines,
      pollIntervalMs: settings.current.pollIntervalMs ?? CONFIG_DEFAULTS.pollIntervalMs,
      /**
       * Whether Resolve can work at all right now. Without an address or a
       * stored password the panel offers the Gerrit deep link instead of a
       * button that is guaranteed to fail.
       */
      canResolve: state.baseUrl.trim() !== ''
        && (await ctx.credentials.describe(CREDENTIAL_REF).catch(() => ({ configured: false }))).configured === true,
    }),

    /** Persist the connection settings and report whether the credentials exist. */
    saveSettings: async (payload) => {
      state.baseUrl = typeof payload?.baseUrl === 'string' ? normalizeBaseUrl(payload.baseUrl) : state.baseUrl
      state.username = typeof payload?.username === 'string' ? payload.username.trim() : state.username
      rehostTracked(state)
      await writeState(state)
      mineCache = { at: 0, value: undefined }
      const info = await ctx.credentials.describe(CREDENTIAL_REF).catch(() => ({ configured: false, writable: true }))
      return { baseUrl: state.baseUrl, username: state.username, credentialConfigured: info.configured === true }
    },

    /** Report whether the HTTP password is stored, without ever returning it. */
    describe: async () => {
      const info = await ctx.credentials.describe(CREDENTIAL_REF).catch(() => ({ configured: false, writable: true }))
      return { configured: info.configured === true, writable: info.writable !== false }
    },

    /** Store the Gerrit HTTP password in the credentials service (never in this plugin's file). */
    setPassword: async (payload) => {
      const value = typeof payload?.password === 'string' ? payload.password : ''
      if (value.trim() === '') throw new GerritError('bad-input', 'The HTTP password is empty.')
      await ctx.credentials.set(CREDENTIAL_REF, value)
      return { configured: true }
    },

    /** Drop the stored HTTP password. */
    clearPassword: async () => {
      await ctx.credentials.unset(CREDENTIAL_REF).catch(() => undefined)
      return { configured: false }
    },

    /** Probe the connection once so the panel can show a truthful state. */
    verify: async () => {
      const version = await gerritFetch(ctx, state, '/a/config/server/version')
      return { version: typeof version === 'string' ? version.replace(/^"|"$/gu, '') : 'ok' }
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
      return { changes, worktrees: state.worktrees }
    },

    /** One change with comments, votes and checks. */
    detail: async (payload) => snapshotOf(ctx, state, String(payload?.key ?? ''), { withDetail: true }),

    /** The change's patch text, capped for rendering. */
    diff: async (payload) => {
      const key = String(payload?.key ?? '')
      const entry = state.tracked[key]
      if (entry === undefined) throw new GerritError('not-tracked', `change ${key} is not tracked`)
      const detail = await gerritFetch(ctx, state, `/a/changes/${String(entry.number)}/detail?o=CURRENT_REVISION`)
      const current = detail.revisions?.[detail.current_revision]
      if (current === undefined) throw new GerritError('no-revision', 'This change has no patch set that can be read.')
      const text = await patchText(ctx, state, detail._number, current.commit)
      const capped = capDiff(text, settings.current.diffLimitLines ?? 2000)
      return { ...capped, patchSet: current._number }
    },

    /** Start tracking a change from pasted text. */
    track: async (payload) => {
      const sessionId = String(payload?.sessionId ?? '')
      const input = String(payload?.input ?? '')
      if (state.baseUrl.trim() === '') throw new GerritError('not-configured', 'Configure the Gerrit address and username in the panel first.')
      const number = await resolveChangeNumber(ctx, state, input)
      const detail = await gerritFetch(ctx, state, `/a/changes/${String(number)}/detail?o=CURRENT_REVISION`)
      const host = hostOf(state.baseUrl)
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
      const query = typed === '' ? (settings.current.defaultQuery ?? CONFIG_DEFAULTS.defaultQuery) : typed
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
      if (!fresh && mineCache.value !== undefined && Date.now() - mineCache.at < MINE_CACHE_MS) return mineCache.value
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
      try {
        return await mineInFlight
      } finally {
        mineInFlight = undefined
      }
    },

    /** Stop tracking one change in this session. */
    untrack: async (payload) => {
      const key = String(payload?.key ?? '')
      delete state.tracked[key]
      delete state.worktrees[key]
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

    /** Local working tree of the session's repository. */
    localChanges: async (payload) => localChangesOf(cwdOf(String(payload?.sessionId ?? ''))),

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
      const root = await repoRoot(cwd)
      const digest = String(payload?.key ?? '').replace(/[^0-9]/gu, '') || 'unknown'
      const text = typeof payload?.text === 'string' ? payload.text : ''
      if (text.trim() === '') throw new GerritError('bad-input', 'There is nothing to write.')
      const directory = join(root, '.scratch')
      await mkdir(directory, { recursive: true })
      const path = join(directory, `gerrit-review-${digest}.md`)
      await writeFile(path, `${text}\n`, 'utf8')
      return { path }
    },

    /** Worktrees of the session's repository plus those this plugin created. */
    worktrees: async (payload) => {
      const cwd = cwdOf(String(payload?.sessionId ?? ''))
      const root = cwd === undefined ? undefined : await repoRoot(cwd)
      return {
        root,
        trees: root === undefined ? [] : await listWorktrees(root),
        created: state.worktrees,
      }
    },

    /** Create an isolated worktree for a tracked change and apply its patch. */
    createWorktree: async (payload) => createWorktree(ctx, state, cwdOf(String(payload?.sessionId ?? '')), String(payload?.key ?? '')),

    /** Remove a worktree the user explicitly asked to drop. */
    removeWorktree: async (payload) => {
      const path = String(payload?.path ?? '')
      if (!isAbsolute(path)) throw new GerritError('bad-input', 'A worktree path must be absolute.')
      const cwd = cwdOf(String(payload?.sessionId ?? ''))
      const root = cwd === undefined ? undefined : await repoRoot(cwd)
      if (root === undefined) throw new GerritError('not-a-repo', 'The session directory is not inside a git repository.')
      const result = await runGit(['worktree', 'remove', '--force', path], root, 30000)
      if (result.code !== 0) throw new GerritError('worktree', result.stderr.trim() || 'git worktree remove failed')
      for (const [key, value] of Object.entries(state.worktrees)) {
        if (value.path === path) delete state.worktrees[key]
      }
      await writeState(state)
      return { removed: path }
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
 * on this plugin's fiber has no such dependency, and `requestRejection` applies
 * the same Host/Origin fence the shipped routes use.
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
      const rejection = ctx.connection.requestRejection(req)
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
        url: changeUrl(state, detail.project, detail._number, current?._number),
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
  if (state.baseUrl === '' && typeof config?.baseUrl === 'string' && config.baseUrl.trim() !== '') {
    state.baseUrl = normalizeBaseUrl(config.baseUrl)
  }
  if (state.username === '' && typeof config?.username === 'string') state.username = config.username.trim()
  // A document written against another Gerrit carries keys that match nothing;
  // re-key once here so the panel never shows rows that cannot resolve.
  const rehosted = rehostTracked(state)
  settings.current = config ?? CONFIG_DEFAULTS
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
}

/**
 * Configuration handed to the endpoint table; a module-level cell keeps the RPC
 * handlers free of a closure over `apply`'s argument.
 */
const settings = { current: CONFIG_DEFAULTS }
