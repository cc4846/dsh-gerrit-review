/**
 * Plain-Node Gerrit client shared by the DSH host and the Codex MCP server.
 *
 * The DSH host talks to Gerrit through its plugin context and credential store;
 * the MCP server runs as a bare process. Everything the two need in common —
 * the HTTP shape, the auth header, the thread folding and the row mapping —
 * lives here so the two front ends cannot drift apart. Callers pass the
 * connection (`baseUrl`, `username`, `password`); nothing here reads DSH state.
 */

/** A Gerrit failure carrying a stable code the callers switch on. */
export class GerritError extends Error {
  /**
   * @param code - one of auth, not-found, rate-limited, server, request,
   *   network, timeout, bad-input, stale, empty-reply, not-configured.
   * @param message - operator-readable explanation.
   */
  constructor(code, message) {
    super(message)
    this.name = 'GerritError'
    this.code = code
  }
}

/** Gerrit caps inline patch size itself; this is the render cap the panel promised. */
export const ABSOLUTE_DIFF_LINE_CAP = 20000

/** Longest row list one search returns. */
export const QUERY_LIMIT = 25

/** Longest row list one "my changes" scope returns. */
export const MINE_LIMIT = 10

/** The Gerrit scopes behind "my changes", in display order (mirrors the web UI menu). */
export const MINE_GROUPS = [
  { id: 'attention', query: 'is:open attention:self' },
  { id: 'owner', query: 'is:open owner:self' },
  { id: 'reviewer', query: 'is:open reviewer:self' },
  { id: 'cc', query: 'is:open cc:self' },
]

/**
 * Strip Gerrit's anti-XSSI prefix from a response body.
 * @param text - raw body.
 * @returns the JSON text without the magic line.
 */
export function stripMagic(text) {
  if (text.startsWith(")]}'")) {
    const newline = text.indexOf('\n')
    return newline === -1 ? '' : text.slice(newline + 1)
  }
  return text
}

/**
 * Map an HTTP status onto the stable error codes.
 * @param status - response status.
 * @returns the code callers switch on.
 */
export function codeForStatus(status) {
  if (status === 401 || status === 403) return 'auth'
  if (status === 404) return 'not-found'
  if (status === 429) return 'rate-limited'
  if (status >= 500) return 'server'
  return 'request'
}

/**
 * Normalize a user-entered base URL (drop trailing slashes, require http/https).
 * An empty value means "not configured" and stays empty.
 * @param value - raw text.
 * @returns the canonical base URL.
 */
export function normalizeBaseUrl(value) {
  const text = String(value ?? '').trim().replace(/\/+$/u, '')
  if (!text) return ''
  if (!/^https?:\/\//iu.test(text)) throw new GerritError('bad-input', 'The Gerrit address must start with http:// or https://.')
  return text
}

/**
 * Extract the host authority from a base URL.
 * @param baseUrl - canonical base URL.
 * @returns the host (with port when present).
 */
export function hostOf(baseUrl) {
  try {
    return new URL(baseUrl).host
  } catch {
    return baseUrl
  }
}

/**
 * Parse whatever the user pasted into a change number.
 *
 * Accepts a bare number, Gerrit deep links, `/c/<project>/+/<n>`, a ref key, or
 * text ending with the number. A `Change-Id` (`I...`) is not numeric, so it
 * comes back undefined here and is resolved by a lookup instead.
 * @param input - raw text from the panel or from the agent.
 * @returns the change number, or undefined when nothing numeric is present.
 */
export function changeNumberFrom(input) {
  const text = String(input ?? '').trim()
  const url = /\/c\/(?:[^?\s]+?)\/\+\/(\d{1,9})/u.exec(text)
  if (url !== null) return Number(url[1])
  const keyed = /^gerrit:[^#\s]+#(\d{1,9})$/iu.exec(text)
  if (keyed !== null) return Number(keyed[1])
  const lone = /^#?(\d{1,9})$/u.exec(text)
  if (lone !== null) return Number(lone[1])
  const trailing = /(?:^|\s)#?(\d{1,9})$/u.exec(text)
  if (trailing !== null) return Number(trailing[1])
  return undefined
}

/**
 * Pull a `Change-Id` out of pasted text.
 * @param input - raw text.
 * @returns the id with its `I` prefix, or undefined when there is none.
 */
export function changeIdFrom(input) {
  const found = /\bI[0-9a-f]{40}\b/u.exec(String(input ?? ''))
  return found === null ? undefined : found[0]
}

/**
 * Build the flat ref key the DSH state and the panel use.
 * @param host - Gerrit host authority.
 * @param project - project name.
 * @param number - change number.
 * @returns `gerrit:<host>/<project>#<number>`, lower-cased for stable comparison.
 */
export function refKey(host, project, number) {
  return `gerrit:${host}/${project}#${number}`.toLowerCase()
}

/**
 * Build the browser URL of a change (optionally at a patch set).
 * @param baseUrl - canonical base URL.
 * @param project - project name.
 * @param number - change number.
 * @param patchSet - patch set number, when known.
 * @returns the absolute URL.
 */
export function changeUrl(baseUrl, project, number, patchSet) {
  const suffix = patchSet === undefined ? '' : `/${String(patchSet)}`
  return `${baseUrl}/c/${project}/+/${String(number)}${suffix}`
}

/**
 * Read the changed lines of a unified diff into a compact file summary.
 * @param text - `git diff --numstat` output.
 * @returns per-file added/deleted counts.
 */
export function parseNumstat(text) {
  const files = []
  for (const line of String(text ?? '').split('\n')) {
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
 * Fold Gerrit's check states onto the five states the panel shows.
 * @param state - raw Gerrit checker state.
 * @returns `success | failure | pending | neutral | skipped`.
 */
export function normalizeCheckState(state) {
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
 * Truncate a patch to a line cap, reporting what was cut.
 * @param text - unified diff.
 * @param limit - maximum lines to keep (0 means the absolute cap).
 * @param absoluteCap - hard ceiling.
 * @returns the kept text plus the truncation fact.
 */
export function capDiff(text, limit, absoluteCap = ABSOLUTE_DIFF_LINE_CAP) {
  const lines = String(text ?? '').split('\n')
  const cap = Math.min(limit > 0 ? limit : absoluteCap, absoluteCap)
  if (lines.length <= cap) return { text: String(text ?? ''), truncated: false, totalLines: lines.length }
  return { text: lines.slice(0, cap).join('\n'), truncated: true, totalLines: lines.length }
}

/**
 * Fold Gerrit's flat comment list into reply threads.
 *
 * A thread's resolution state lives on its last reply, not on the comment that
 * started it: after Done, the original comment still carries `unresolved: true`
 * while the thread is closed. Every thread is folded onto its root so callers
 * see (and count) the state Gerrit shows.
 * @param flat - comment objects (Gerrit `CommentInfo` shape, with `in_reply_to`).
 * @returns `{ threads, flat }` where threads is root-id → `{ root, items, unresolved }`.
 */
export function foldThreads(flat) {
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
    const tail = list.reduce((latest, item) => ((item.updated ?? '') >= (latest.updated ?? '') ? item : latest))
    // Only an explicit `unresolved: true` on the last reply keeps a thread open;
    // Gerrit omits the field on ordinary replies.
    const unresolved = tail.unresolved === true
    for (const item of list) {
      item.isRoot = item.id === rootId
      item.unresolved = item.isRoot ? unresolved : false
    }
  }
  // Keep the file order Gerrit sent (it follows the patch), and only order by
  // line inside a file, so the list lines up with the diff the reader sees.
  const order = new Map()
  for (const item of flat) if (!order.has(item.file)) order.set(item.file, order.size)
  flat.sort((left, right) => (left.file === right.file
    ? (left.line ?? 0) - (right.line ?? 0)
    : order.get(left.file) - order.get(right.file)))
  return { threads, flat }
}

/**
 * Map one `CommentInfo` (Gerrit API shape) onto the flat shape callers render.
 * @param file - file the comment belongs to.
 * @param item - Gerrit comment.
 * @returns the flattened comment.
 */
export function mapComment(file, item) {
  return {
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
  }
}

/**
 * Flatten Gerrit's file → comments map into a sorted list of threads.
 * @param commentsByFile - the `/comments` response.
 * @returns `{ flat, threads }`; flat is ordered by file then line.
 */
export function flattenComments(commentsByFile) {
  const flat = []
  for (const [file, list] of Object.entries(commentsByFile ?? {})) {
    for (const item of list ?? []) flat.push(mapComment(file, item))
  }
  return foldThreads(flat)
}

/**
 * Map one change query row onto the flat shape callers list.
 * @param baseUrl - canonical base URL, for the browser URL.
 * @param row - Gerrit `ChangeInfo`.
 * @returns the mapped row.
 */
export function mapQueryRow(baseUrl, row) {
  return {
    number: row._number,
    project: row.project,
    branch: row.branch,
    subject: row.subject,
    status: row.status,
    owner: row.owner === undefined ? '' : (row.owner.name ?? row.owner.username ?? ''),
    ownerUsername: row.owner?.username ?? '',
    url: changeUrl(baseUrl, row.project, row._number),
    updated: row.updated,
  }
}

/**
 * Create a Gerrit client bound to one connection.
 *
 * @param options.baseUrl - Gerrit base URL, e.g. https://gerrit.example.com.
 * @param options.username - HTTP user name.
 * @param options.password - HTTP password; an empty string sends no auth header.
 * @param options.fetchImpl - fetch implementation (tests inject one).
 * @param options.timeoutMs - per-request timeout.
 * @returns the client; every method rejects with a `GerritError`.
 */
export function createClient(options = {}) {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const username = String(options.username ?? '').trim()
  const password = String(options.password ?? '')
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 25000
  if (typeof fetchImpl !== 'function') throw new GerritError('network', 'No fetch implementation is available: Node 20+ is required.')

  const authorization = password === ''
    ? undefined
    : `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`

  /**
   * Perform one authenticated Gerrit request.
   * @param path - path beginning with `/a/` for an authenticated endpoint.
   * @param init - extra fetch options.
   * @returns the parsed JSON body (or null for an empty body).
   */
  async function request(path, init = {}) {
    if (baseUrl === '') throw new GerritError('not-configured', 'The Gerrit address is not configured yet.')
    const headers = { accept: 'application/json', ...(init.headers ?? {}) }
    if (authorization !== undefined) headers.authorization = authorization
    const control = new AbortController()
    const timer = setTimeout(() => control.abort(), timeoutMs)
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, { ...init, headers, signal: control.signal })
      const text = await response.text()
      const body = stripMagic(text)
      if (!response.ok) {
        const hint = response.status === 401 || response.status === 403
          ? 'The credentials are missing or rejected: check the Gerrit username and HTTP password.'
          : body.slice(0, 300)
        throw new GerritError(codeForStatus(response.status), `Gerrit ${String(response.status)}: ${hint}`)
      }
      if (body.trim() === '') return null
      return JSON.parse(body)
    } catch (error) {
      if (error instanceof GerritError) throw error
      if (error.name === 'AbortError') throw new GerritError('timeout', `The Gerrit request to ${baseUrl} timed out.`)
      throw new GerritError('network', `Could not reach Gerrit at ${baseUrl}: ${String(error.message)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Ask Gerrit for the changes matching one query.
   * @param query - a Gerrit search expression, operators included.
   * @param limit - maximum rows.
   * @returns the mapped rows.
   */
  async function queryChanges(query, limit = QUERY_LIMIT) {
    const rows = await request(
      `/a/changes/?q=${encodeURIComponent(query)}&n=${String(limit)}&o=CURRENT_REVISION&o=DETAILED_LABELS&o=DETAILED_ACCOUNTS`,
    )
    return (Array.isArray(rows) ? rows : []).map((row) => mapQueryRow(baseUrl, row))
  }

  /**
   * The changes the signed-in account is involved in, grouped like Gerrit's menu.
   *
   * Each scope is fetched separately so one unsupported operator (an older
   * Gerrit without the attention set) costs only that group, and a change
   * appearing twice is listed once.
   * @param limit - rows per group.
   * @returns `{ groups: [{ id, query, changes, error? }] }`.
   */
  async function myChanges(limit = MINE_LIMIT) {
    const results = await Promise.all(MINE_GROUPS.map(async (group) => {
      try {
        return { id: group.id, query: group.query, changes: await queryChanges(group.query, limit) }
      } catch (error) {
        return {
          id: group.id,
          query: group.query,
          changes: [],
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }))
    const seen = new Set()
    const groups = results.map((group) => ({
      ...group,
      changes: group.changes.filter((row) => {
        if (seen.has(row.number)) return false
        seen.add(row.number)
        return true
      }),
    }))
    return { groups }
  }

  /**
   * Everything one change carries: metadata, votes, patch set, optional comments and checks.
   * @param input - change number, URL or Change-Id.
   * @param options.withComments - also fetch the comment threads.
   * @returns the snapshot callers render.
   */
  async function changeDetail(input, options = {}) {
    const number = await resolveChangeNumber(input)
    const detail = await request(`/a/changes/${String(number)}/detail?o=LABELS&o=DETAILED_LABELS&o=CURRENT_REVISION&o=CURRENT_COMMIT&o=MESSAGES&o=CHECK&o=DETAILED_ACCOUNTS`)
    const current = detail.current_revision === undefined ? undefined : detail.revisions?.[detail.current_revision]
    const votes = []
    for (const [label, value] of Object.entries(detail.labels ?? {})) {
      for (const vote of value.all ?? []) {
        if (vote.value === 0 || vote.value === '0') continue
        votes.push({ label, value: Number(vote.value), who: vote.name ?? vote.username ?? '', username: vote.username ?? '' })
      }
    }
    const snapshot = {
      number: detail._number,
      project: detail.project,
      branch: detail.branch,
      subject: detail.subject,
      status: detail.status,
      owner: detail.owner === undefined ? '' : (detail.owner.name ?? detail.owner.username ?? ''),
      ownerUsername: detail.owner?.username ?? '',
      url: changeUrl(baseUrl, detail.project, detail._number, current?._number),
      patchSet: current === undefined ? undefined : {
        number: current._number,
        revision: current.commit,
        createdOn: current.created,
      },
      votes,
      unresolvedCount: 0,
      commentCount: 0,
      checks: [],
    }
    if (options.withComments !== true) return snapshot

    const [comments, checks] = await Promise.all([
      request(`/a/changes/${String(detail._number)}/comments`).catch(() => null),
      current === undefined
        ? Promise.resolve(null)
        : request(`/a/changes/${String(detail._number)}/revisions/${current.commit}/checks`).catch(() => null),
    ])
    const { threads, flat } = flattenComments(comments)
    snapshot.comments = flat
    snapshot.threads = [...threads.values()].map((thread) => ({
      root: thread[0],
      items: thread,
      unresolved: thread[0].unresolved,
    }))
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
   * The comment threads of one change.
   * @param input - change number, URL or Change-Id.
   * @returns `{ flat, threads }`; threads is root-id → items.
   */
  async function changeComments(input) {
    const number = await resolveChangeNumber(input)
    const comments = await request(`/a/changes/${String(number)}/comments`)
    return { ...flattenComments(comments), number }
  }

  /**
   * Decode the base64 patch Gerrit returns for one revision.
   * @param input - change number, URL or Change-Id.
   * @param revision - commit hash, or `current`.
   * @returns the unified diff text.
   */
  async function patchText(input, revision = 'current') {
    const number = await resolveChangeNumber(input)
    const encoded = await request(`/a/changes/${String(number)}/revisions/${encodeURIComponent(revision)}/patch`)
    if (typeof encoded !== 'string' || encoded === '') return ''
    return Buffer.from(encoded, 'base64').toString('utf8')
  }

  /**
   * Post a reply to one change, or to one comment thread.
   *
   * A plain reply is a change message. A thread reply carries the comment's own
   * file and `in_reply_to`, which is how Gerrit records a Done: a thread's
   * resolution state lives on its last comment, so `unresolved: false` on the
   * new reply resolves it without rewriting the original comment.
   * @param input - change number, URL or Change-Id.
   * @param payload.message - reply text (may be empty for a Done).
   * @param payload.commentId - thread root to answer, when replying to a thread.
   * @param payload.file - file the thread belongs to (required with commentId).
   * @param payload.unresolved - `false` marks the thread Done.
   * @returns `{ posted: true }`.
   */
  async function reply(input, payload = {}) {
    const number = await resolveChangeNumber(input)
    const text = typeof payload.message === 'string' ? payload.message.trim() : ''
    const commentId = typeof payload.commentId === 'string' ? payload.commentId.trim() : ''
    // Resolving an answered thread carries no text: Gerrit stores the flag on a
    // new reply, so the review input can hold the flag alone.
    const flagOnly = text === '' && commentId !== '' && payload.unresolved === false
    if (text === '' && !flagOnly) throw new GerritError('empty-reply', 'The reply is empty.')
    const body = { notify: 'OWNER' }
    if (commentId === '') {
      if (payload.unresolved === false) throw new GerritError('bad-input', 'Marking the whole change resolved is not supported: reply to a thread instead.')
      body.message = text
    } else {
      const file = typeof payload.file === 'string' ? payload.file : ''
      if (file.trim() === '') throw new GerritError('bad-input', 'A thread reply needs the file the comment belongs to.')
      const comment = { in_reply_to: commentId }
      if (text !== '') comment.message = text
      if (payload.unresolved === false) comment.unresolved = false
      body.comments = { [file]: [comment] }
    }
    try {
      await request(`/a/changes/${String(number)}/revisions/current/review`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    } catch (error) {
      throw replyError(error)
    }
    return { posted: true }
  }

  /**
   * Resolve threads by comment id, optionally with a message.
   * @param input - change number, URL or Change-Id.
   * @param ids - comment ids to resolve.
   * @param message - optional message posted with the review.
   * @returns `{ resolved }` — how many threads the request carried.
   */
  async function resolveThreads(input, ids, message) {
    const number = await resolveChangeNumber(input)
    const wanted = new Set((Array.isArray(ids) ? ids : []).filter((value) => typeof value === 'string'))
    if (wanted.size === 0) throw new GerritError('bad-input', 'No comment was selected to resolve.')
    const comments = await request(`/a/changes/${String(number)}/comments`)
    const carry = {}
    let carried = 0
    for (const [file, list] of Object.entries(comments ?? {})) {
      for (const item of list ?? []) {
        if (!wanted.has(item.id)) continue
        if (carry[file] === undefined) carry[file] = []
        carry[file].push({ id: item.id, unresolved: false })
        carried += 1
      }
    }
    if (carried === 0) throw new GerritError('stale', 'The selected comments changed on Gerrit; refresh and try again.')
    const body = { comments: carry, notify: 'OWNER' }
    if (typeof message === 'string' && message.trim() !== '') body.message = message.trim()
    await request(`/a/changes/${String(number)}/revisions/current/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { resolved: carried }
  }

  /**
   * Mark one comment thread Done (flag only, no text).
   * @param input - change number, URL or Change-Id.
   * @param commentId - thread root id.
   * @param file - file the thread belongs to.
   * @returns `{ posted: true }`.
   */
  async function markDone(input, commentId, file) {
    return reply(input, { commentId, file, unresolved: false })
  }

  /**
   * Resolve a pasted change reference to its number, asking Gerrit for a Change-Id.
   * @param input - change number, URL, ref key or Change-Id.
   * @returns the change number.
   */
  async function resolveChangeNumber(input) {
    const direct = changeNumberFrom(input)
    if (direct !== undefined) return direct
    const changeId = changeIdFrom(input)
    if (changeId === undefined) {
      throw new GerritError('bad-input', 'That is not a change: pass a Gerrit change number, a change URL, or a Change-Id (I...).')
    }
    const rows = await request(`/a/changes/?q=${encodeURIComponent(`change:${changeId}`)}&n=1`)
    const first = Array.isArray(rows) ? rows[0] : undefined
    if (first === undefined || typeof first._number !== 'number') {
      throw new GerritError('not-found', `No change on this Gerrit carries Change-Id ${changeId}.`)
    }
    return first._number
  }

  return {
    baseUrl,
    username,
    hasCredentials: authorization !== undefined,
    request,
    queryChanges,
    myChanges,
    changeDetail,
    changeComments,
    patchText,
    reply,
    resolveThreads,
    markDone,
    resolveChangeNumber,
  }
}

/**
 * Give a rejected reply a code callers can explain.
 * @param error - failure raised by the client.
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
