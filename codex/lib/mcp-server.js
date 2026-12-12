#!/usr/bin/env node
/**
 * Gerrit Review for Codex — an MCP server over stdio.
 *
 * Codex (the CLI, or the ChatGPT desktop app) launches this file as a child
 * process and speaks JSON-RPC on stdin/stdout. The server exposes the review
 * workflow as tools: the changes you are involved in, a search, one change's
 * details and threads, its patch, replies, Done flags and a handoff note.
 *
 * There is deliberately no dependency on the DSH host: the connection comes
 * from the environment or a small config file, so the same repository serves
 * both front ends. Keep stdout for protocol frames only; log to stderr.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  GerritError,
  capDiff,
  createClient,
  MINE_GROUPS,
  QUERY_LIMIT,
} from './gerrit-core.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE = JSON.parse(await readFile(join(HERE, '..', 'package.json'), 'utf8'))
const PROTOCOL_VERSION = '2025-06-18'

/**
 * Where the connection comes from, in order: explicit env vars, then a config
 * file. The password stays out of both when the user prefers
 * GERRIT_HTTP_PASSWORD, which is the recommended setting.
 * @returns `{ baseUrl, username, password, timeoutMs }`.
 */
async function loadConnection() {
  const env = process.env
  const configPath = env.GERRIT_REVIEW_CONFIG ?? defaultConfigPath()
  let file = {}
  try {
    file = JSON.parse(await readFile(configPath, 'utf8'))
  } catch (error) {
    if (!(error?.code === 'ENOENT' || error?.name === 'SyntaxError')) {
      throw new GerritError('bad-input', `Cannot read the Gerrit Review config at ${configPath}: ${String(error.message)}`)
    }
  }
  const pick = (...values) => {
    for (const value of values) {
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
    return ''
  }
  return {
    baseUrl: pick(env.GERRIT_URL, file.baseUrl),
    username: pick(env.GERRIT_USERNAME, file.username),
    password: pick(env.GERRIT_HTTP_PASSWORD, file.httpPassword, file.password),
    timeoutMs: Number(env.GERRIT_REVIEW_TIMEOUT_MS ?? file.timeoutMs ?? 25000) || 25000,
    configPath,
  }
}

/** The per-user config file: `%APPDATA%\dsh-gerrit-review\config.json` on Windows, XDG elsewhere. */
function defaultConfigPath() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming')
    return join(appData, 'dsh-gerrit-review', 'config.json')
  }
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config')
  return join(base, 'dsh-gerrit-review', 'config.json')
}

let cached

/**
 * Build (once) the Gerrit client, with a message the agent can act on when the
 * connection is missing.
 * @returns the client.
 */
async function client() {
  if (cached !== undefined) return cached
  const connection = await loadConnection()
  if (connection.baseUrl === '') {
    throw new GerritError(
      'not-configured',
      `Gerrit Review is not configured. Set GERRIT_URL and GERRIT_USERNAME (and GERRIT_HTTP_PASSWORD) in the MCP server environment, or write ${connection.configPath} with {"baseUrl": "https://gerrit.example.com", "username": "you"}.`,
    )
  }
  cached = createClient(connection)
  cached.configPath = connection.configPath
  return cached
}

/** One row of a search result as a markdown line. */
function rowLine(row) {
  return `- **#${row.number}** ${row.subject} — ${row.project}/${row.branch} · ${row.status} · owner ${row.owner || '?'} · ${row.url}`
}

/** Render a "my changes" answer. */
function formatMyChanges(groups) {
  const out = []
  for (const group of groups) {
    out.push(`## ${groupLabel(group.id)} (${group.changes.length})`)
    if (group.error !== undefined) out.push(`> query failed: ${group.error}`)
    if (group.changes.length === 0) out.push('_none_')
    for (const row of group.changes) out.push(rowLine(row))
    out.push('')
  }
  return out.join('\n')
}

/** Human labels for the four Gerrit scopes. */
function groupLabel(id) {
  switch (id) {
    case 'attention': return 'Waiting on me'
    case 'owner': return 'Owned by me'
    case 'reviewer': return 'Review requested'
    case 'cc': return 'Copied on'
    default: return id
  }
}

/** Render one thread. */
function threadBlock(thread, index) {
  const root = thread.items[0]
  const state = thread.unresolved ? 'UNRESOLVED' : 'resolved'
  const where = `${root.file}${root.line === undefined ? '' : `:${String(root.line)}`}`
  const lines = [`### ${String(index)}. ${where} — ${state} — thread ${root.id}`, `patch set ${root.patchSet ?? '?'}, ${root.author || '?'}, updated ${root.updated || '?'}`]
  for (const item of thread.items) lines.push(`- ${item.author || '?'}: ${item.message.replace(/\n/gu, '\n  ')}`)
  return lines.join('\n')
}

/** Format one change snapshot. */
function formatDetail(snapshot) {
  const lines = [
    `# Change ${String(snapshot.number)} — ${snapshot.subject}`,
    `- project: ${snapshot.project}`,
    `- branch: ${snapshot.branch}`,
    `- status: ${snapshot.status}`,
    `- owner: ${snapshot.owner || '?'}`,
    `- patch set: ${snapshot.patchSet === undefined ? '?' : String(snapshot.patchSet.number)}${snapshot.patchSet === undefined ? '' : ` (${snapshot.patchSet.revision.slice(0, 10)})`}`,
    `- url: ${snapshot.url}`,
    `- votes: ${snapshot.votes.length === 0 ? '_none_ ' : snapshot.votes.map((vote) => `${vote.label}${vote.value > 0 ? '+' : ''}${String(vote.value)} (${vote.who})`).join(', ')}`,
    `- checks: ${snapshot.checks.length === 0 ? '_none_ ' : snapshot.checks.map((check) => `${check.name}: ${check.state}`).join(', ')}`,
    `- comments: ${String(snapshot.commentCount)} (${String(snapshot.unresolvedCount)} unresolved threads)`,
  ]
  if (snapshot.threads !== undefined) {
    const unresolved = snapshot.threads.filter((thread) => thread.unresolved)
    lines.push('', `## Unresolved threads (${String(unresolved.length)})`)
    if (unresolved.length === 0) lines.push('_none_')
    unresolved.forEach((thread, index) => lines.push(threadBlock(thread, index + 1), ''))
  }
  return lines.join('\n')
}

/**
 * Build the handoff markdown: the change, its unresolved threads, and what the
 * agent is expected to do with them.
 */
function handoffMarkdown(snapshot) {
  const unresolved = (snapshot.threads ?? []).filter((thread) => thread.unresolved)
  const lines = [
    `# Gerrit review handoff — #${String(snapshot.number)} ${snapshot.subject}`,
    '',
    `- change: ${snapshot.url}`,
    `- project: ${snapshot.project}`,
    `- branch: ${snapshot.branch}`,
    `- status: ${snapshot.status}`,
    `- owner: ${snapshot.owner || '?'}`,
    `- patch set: ${snapshot.patchSet === undefined ? '?' : String(snapshot.patchSet.number)}`,
    `- unresolved threads: ${String(unresolved.length)}`,
    '',
    '## Comments to address',
    '',
  ]
  if (unresolved.length === 0) lines.push('_No unresolved threads: this change is waiting on nothing._')
  unresolved.forEach((thread, index) => lines.push(threadBlock(thread, index + 1), ''))
  lines.push(
    '## How to answer',
    '',
    '- Fix the problems in the workspace, then run the tests the project documents.',
    '- Post one reply per thread with `gerrit_reply` (pass `commentId` and `file` from the thread).',
    '- When a thread is truly done, call `gerrit_reply` with `resolve: true`, or `gerrit_mark_done` when you have nothing to say.',
    '- Do not push to Gerrit: the change owner pushes, and the plugin only records the review answer.',
  )
  return lines.join('\n')
}

/** The MCP tool table. */
const TOOLS = [
  {
    name: 'gerrit_my_changes',
    title: 'My Gerrit changes',
    description: 'List the open Gerrit changes the signed-in account is involved in, grouped as waiting on me, owned by me, review requested, and copied on. Use this first when the user asks "what needs my review".',
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => formatMyChanges((await (await client()).myChanges()).groups),
  },
  {
    name: 'gerrit_search_changes',
    title: 'Search Gerrit changes',
    description: 'Search Gerrit with a Gerrit query expression (e.g. "is:open owner:self", "status:merged after:2026-01-01", "change:12345").',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Gerrit search expression.' },
        limit: { type: 'number', description: `Maximum rows (default ${String(QUERY_LIMIT)}).` },
      },
      required: ['query'],
      additionalProperties: false,
    },
    run: async (args) => {
      const query = String(args?.query ?? '').trim()
      if (query === '') throw new GerritError('bad-input', 'Pass a Gerrit query.')
      const limit = Math.min(Math.max(Number(args?.limit ?? QUERY_LIMIT), 1), 100)
      const rows = await (await client()).queryChanges(query, limit)
      return rows.length === 0 ? `No change matches \`${query}\`.` : rows.map(rowLine).join('\n')
    },
  },
  {
    name: 'gerrit_change_detail',
    title: 'Gerrit change detail',
    description: 'One change: metadata, votes, checks, patch set, and (by default) its comment threads with resolution state. Accepts the change number, a change URL or a Change-Id.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        change: { type: 'string', description: 'Change number, Gerrit URL, or Change-Id (I...).' },
        comments: { type: 'boolean', description: 'Include the comment threads (default true).' },
      },
      required: ['change'],
      additionalProperties: false,
    },
    run: async (args) => {
      const snapshot = await (await client()).changeDetail(args.change, { withComments: args?.comments !== false })
      return formatDetail(snapshot)
    },
  },
  {
    name: 'gerrit_change_comments',
    title: 'Gerrit change comments',
    description: 'The comment threads of one change, with each thread id, file, line and resolution state. Use this to know what reviewers asked before replying or marking Done.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: { change: { type: 'string', description: 'Change number, Gerrit URL, or Change-Id.' } },
      required: ['change'],
      additionalProperties: false,
    },
    run: async (args) => {
      const { threads, flat } = await (await client()).changeComments(args.change)
      const list = [...threads.values()].map((items) => ({ root: items[0], items, unresolved: items[0].unresolved }))
      const unresolved = list.filter((thread) => thread.unresolved)
      const head = `# Comments — ${String(flat.length)} comment(s), ${String(unresolved.length)} unresolved thread(s)\n`
      const sections = list.map((thread, index) => threadBlock(thread, index + 1))
      return [head, ...sections].join('\n')
    },
  },
  {
    name: 'gerrit_change_patch',
    title: 'Gerrit change patch',
    description: 'The unified diff of one patch set (current by default), truncated at a line cap. Use it to review what actually changed before answering comments.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        change: { type: 'string', description: 'Change number, Gerrit URL, or Change-Id.' },
        revision: { type: 'string', description: 'Commit hash of the patch set, or omit for the current one.' },
        maxLines: { type: 'number', description: 'Line cap (default 2000).' },
      },
      required: ['change'],
      additionalProperties: false,
    },
    run: async (args) => {
      const text = await (await client()).patchText(args.change, typeof args?.revision === 'string' && args.revision !== '' ? args.revision : 'current')
      const capped = capDiff(text, Number(args?.maxLines ?? 2000))
      return capped.truncated
        ? `${capped.text}\n\n… truncated (${String(capped.totalLines)} lines total)`
        : capped.text
    },
  },
  {
    name: 'gerrit_reply',
    title: 'Reply on Gerrit',
    description: 'Post a comment on one change, or answer one comment thread. Pass commentId + file to reply inside a thread; pass resolve=true to mark that thread Done with the same reply. Use the thread id and file from gerrit_change_comments.',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        change: { type: 'string', description: 'Change number, Gerrit URL, or Change-Id.' },
        message: { type: 'string', description: 'Reply text. May be empty only when resolving a thread.' },
        commentId: { type: 'string', description: 'Thread id (the root comment id) to reply to.' },
        file: { type: 'string', description: 'File the thread belongs to (required with commentId).' },
        resolve: { type: 'boolean', description: 'Mark the thread resolved (Done) with this reply.' },
      },
      required: ['change'],
      additionalProperties: false,
    },
    run: async (args) => {
      const result = await (await client()).reply(args.change, {
        message: typeof args?.message === 'string' ? args.message : '',
        commentId: typeof args?.commentId === 'string' ? args.commentId : undefined,
        file: typeof args?.file === 'string' ? args.file : undefined,
        unresolved: args?.resolve === true ? false : undefined,
      })
      return result.posted ? 'Posted.' : 'Posted (unexpected result).'
    },
  },
  {
    name: 'gerrit_resolve_threads',
    title: 'Resolve Gerrit threads',
    description: 'Mark one or more comment threads resolved, with an optional message posted in the same review. Prefer gerrit_mark_done for a single thread you have nothing to add to.',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        change: { type: 'string', description: 'Change number, Gerrit URL, or Change-Id.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Thread ids (root comment ids) to resolve.' },
        message: { type: 'string', description: 'Optional message posted with the review.' },
      },
      required: ['change', 'ids'],
      additionalProperties: false,
    },
    run: async (args) => {
      const result = await (await client()).resolveThreads(
        args.change,
        args?.ids,
        typeof args?.message === 'string' ? args.message : undefined,
      )
      return `Resolved ${String(result.resolved)} thread(s).`
    },
  },
  {
    name: 'gerrit_mark_done',
    title: 'Mark a Gerrit thread Done',
    description: 'Mark exactly one comment thread resolved with no reply text (Gerrit calls this Done). Only do it when the thread is really addressed.',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        change: { type: 'string', description: 'Change number, Gerrit URL, or Change-Id.' },
        commentId: { type: 'string', description: 'Thread id (root comment id).' },
        file: { type: 'string', description: 'File the thread belongs to.' },
      },
      required: ['change', 'commentId', 'file'],
      additionalProperties: false,
    },
    run: async (args) => {
      await (await client()).markDone(args.change, String(args.commentId), String(args.file))
      return 'Marked Done.'
    },
  },
  {
    name: 'gerrit_handoff_note',
    title: 'Write a Gerrit handoff note',
    description: 'Write the change and its unresolved threads as a markdown handoff note under <directory>/.scratch/gerrit-review-<number>.md, ready to paste into an agent session. Pass the workspace directory the user is working in.',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        change: { type: 'string', description: 'Change number, Gerrit URL, or Change-Id.' },
        directory: { type: 'string', description: 'Workspace directory to write into (defaults to GERRIT_REVIEW_WORKSPACE or the current directory).' },
      },
      required: ['change'],
      additionalProperties: false,
    },
    run: async (args) => {
      const snapshot = await (await client()).changeDetail(args.change, { withComments: true })
      const root = typeof args?.directory === 'string' && args.directory !== ''
        ? args.directory
        : process.env.GERRIT_REVIEW_WORKSPACE ?? process.cwd()
      const text = handoffMarkdown(snapshot)
      const directory = join(root, '.scratch')
      await mkdir(directory, { recursive: true })
      const path = join(directory, `gerrit-review-${String(snapshot.number)}.md`)
      await writeFile(path, `${text}\n`, 'utf8')
      return `Wrote ${path}\n\n${text}`
    },
  },
  {
    name: 'gerrit_connection',
    title: 'Gerrit connection status',
    description: 'Report the Gerrit Review connection used by this MCP server, and whether credentials are present. Call it when a Gerrit tool fails with a configuration error.',
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const connection = await loadConnection()
      if (connection.baseUrl === '') {
        return `Not configured.\n- config file: ${connection.configPath}\n- env: GERRIT_URL, GERRIT_USERNAME, GERRIT_HTTP_PASSWORD`
      }
      const configured = await client().catch(() => undefined)
      return [
        `- base URL: ${connection.baseUrl}`,
        `- username: ${connection.username || '_(empty)_'}`,
        `- password: ${connection.password === '' ? '_(empty: no auth header will be sent)_' : 'present'}`,
        `- config file: ${connection.configPath}`,
        `- host: ${new URL(connection.baseUrl).host}`,
        `- workspace: ${process.env.GERRIT_REVIEW_WORKSPACE ?? process.cwd()}`,
        configured === undefined ? '- client: failed to build' : '- client: ready',
      ].join('\n')
    },
  },
]

/** Turn the tool table into MCP `tools/list` entries. */
function toolDescriptors() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      readOnlyHint: tool.readOnly === true,
      destructiveHint: false,
      idempotentHint: tool.readOnly === true,
    },
  }))
}

/** Run one tool call. */
async function callTool(name, args) {
  const tool = TOOLS.find((entry) => entry.name === name)
  if (tool === undefined) {
    const error = new Error(`Unknown tool: ${String(name)}`)
    error.code = -32602
    throw error
  }
  try {
    return { content: [{ type: 'text', text: await tool.run(args ?? {}) }] }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { content: [{ type: 'text', text: message }], isError: true }
  }
}

/** Handle one JSON-RPC message; returns the response, or undefined for notifications. */
async function handle(message) {
  const { id, method, params } = message ?? {}
  const isNotification = id === undefined || id === null
  try {
    switch (method) {
      case 'initialize': {
        const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: requested,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'gerrit-review', version: PACKAGE.version },
            instructions: 'Gerrit Review tools: list your queue, search, read a change and its threads, reply, mark threads Done, write a handoff note. Read thread state before replying; only resolve a thread once it is really addressed.',
          },
        }
      }
      case 'notifications/initialized':
      case 'initialized':
        return undefined
      case 'ping':
        return isNotification ? undefined : { jsonrpc: '2.0', id, result: {} }
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: toolDescriptors() } }
      case 'tools/call': {
        const result = await callTool(params?.name, params?.arguments)
        return { jsonrpc: '2.0', id, result }
      }
      case 'resources/list':
        return { jsonrpc: '2.0', id, result: { resources: [] } }
      case 'prompts/list':
        return { jsonrpc: '2.0', id, result: { prompts: [] } }
      default: {
        if (isNotification) return undefined
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${String(method)}` },
        }
      }
    }
  } catch (error) {
    process.stderr.write(`[gerrit-review mcp] ${String(error?.stack ?? error)}\n`)
    if (isNotification) return undefined
    return {
      jsonrpc: '2.0',
      id,
      error: { code: typeof error?.code === 'number' ? error.code : -32603, message: error instanceof Error ? error.message : String(error) },
    }
  }
}

/** Write one protocol frame to stdout. */
function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', (line) => {
  const text = line.trim()
  if (text === '') return
  let message
  try {
    message = JSON.parse(text)
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: expected one JSON-RPC frame per line.' } })
    return
  }
  void handle(message).then((response) => {
    if (response !== undefined) send(response)
  })
})

process.stderr.write(`[gerrit-review mcp] started, ${String(MINE_GROUPS.length)} scopes, version ${PACKAGE.version}\n`)
