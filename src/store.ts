// Note storage over the plugin's own key/value store. The worker owns it so terminal
// insert can read notes without the panel.

import { createHash } from 'node:crypto'

export type Note = {
  text: string
  updatedAt: number
  title?: string
  caret?: number
  // Tab notes: the tab's title when last saved, shown if the tab is later gone.
  terminalTitle?: string
}

export type NoteScope = { workspaceId?: string | null; terminalId?: string | null }

export type NoteStorage = {
  get(key: string): Promise<unknown>
  set(key: string, value: any): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

export type NoteEntry = {
  key: string
  scope: 'global' | 'workspace' | 'terminal'
  workspaceId: string | null
  terminalId: string | null
  title: string
  length: number
  updatedAt: number
}

export const GLOBAL_KEY = 'note:global'
const PREFIX = 'note:'
// Orca refuses nothing at this size; the cap only guards against runaway pastes.
export const MAX_TEXT_CHARS = 2_000_000

export class NoteError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export function noteKey(scope: NoteScope): string {
  const ws = scope.workspaceId
  if (!ws) return GLOBAL_KEY
  if (scope.terminalId) return `${PREFIX}${ws}:term:${scope.terminalId}`
  return `${PREFIX}${ws}:ws`
}

export function parseKey(key: string): Pick<NoteEntry, 'scope' | 'workspaceId' | 'terminalId'> | null {
  if (key === GLOBAL_KEY) return { scope: 'global', workspaceId: null, terminalId: null }
  if (!key.startsWith(PREFIX)) return null
  const rest = key.slice(PREFIX.length)
  if (rest.endsWith(':ws')) return { scope: 'workspace', workspaceId: rest.slice(0, -3), terminalId: null }
  const at = rest.indexOf(':term:')
  if (at > 0) return { scope: 'terminal', workspaceId: rest.slice(0, at), terminalId: rest.slice(at + 6) }
  return null
}

export function deriveTitle(text: string): string {
  for (const line of text.split('\n')) {
    const t = line.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+|>\s*)/, '').trim()
    if (t) return t.length > 80 ? t.slice(0, 80) : t
  }
  return ''
}

// The key that names a workspace in storage and in the panel. Orca's `identity:` and `folder:`
// ids are stable and carry no path, so they are used as they are (notes saved by 1.0.0 keep
// working). Any other id embeds the workspace path: only a short hash of it leaves the worker.
// When Orca gives no id at all, the display name and branch stand in.
export function workspaceKeyOf(ctx: { workspaceId?: unknown; displayName?: unknown; branch?: unknown } | null | undefined): string | null {
  if (!ctx) return null
  const id = typeof ctx.workspaceId === 'string' ? ctx.workspaceId : ''
  if (id.startsWith('identity:') || id.startsWith('folder:')) return id
  if (id) return `raw:${shortHash(id)}`
  const name = typeof ctx.displayName === 'string' ? ctx.displayName : ''
  const branch = typeof ctx.branch === 'string' ? ctx.branch : ''
  if (!name && !branch) return null
  return `name:${shortHash(`${name}|${branch}`)}`
}

function shortHash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 16)
}

export const isEmptyText =(text: string): boolean => text.trim().length === 0

function isNote(v: unknown): v is Note {
  return !!v && typeof v === 'object' && typeof (v as Note).text === 'string'
}

export async function getNote(storage: NoteStorage, scope: NoteScope): Promise<{ key: string; note: Note | null }> {
  const key = noteKey(scope)
  const value = await storage.get(key)
  return { key, note: isNote(value) ? value : null }
}

export async function setNote(
  storage: NoteStorage,
  scope: NoteScope,
  input: { text: unknown; caret?: unknown; title?: unknown; terminalTitle?: unknown },
  now: () => number = Date.now
): Promise<{ key: string; updatedAt: number; bytes: number; deleted?: boolean }> {
  if (typeof input.text !== 'string') throw new NoteError('invalid_params', 'text must be a string')
  if (input.text.length > MAX_TEXT_CHARS) throw new NoteError('too_large', `note is over ${MAX_TEXT_CHARS} characters`)
  const key = noteKey(scope)
  const updatedAt = now()
  // An empty note is not stored: saving empty text removes the key, so empty orphans never pile up.
  if (isEmptyText(input.text)) {
    await storage.delete(key)
    return { key, updatedAt, bytes: 0, deleted: true }
  }
  const note: Note = { text: input.text, updatedAt }
  // A text save keeps the tab title the note already has.
  const prev = await storage.get(key)
  if (isNote(prev) && typeof prev.terminalTitle === 'string') note.terminalTitle = prev.terminalTitle
  if (scope.terminalId && typeof input.terminalTitle === 'string' && input.terminalTitle.trim()) {
    note.terminalTitle = input.terminalTitle.trim().slice(0, 120)
  }
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : deriveTitle(input.text)
  if (title) note.title = title
  if (typeof input.caret === 'number' && Number.isFinite(input.caret) && input.caret >= 0) {
    note.caret = Math.min(Math.floor(input.caret), input.text.length)
  }
  await storage.set(key, note)
  return { key, updatedAt, bytes: input.text.length }
}

export async function listNotes(storage: NoteStorage): Promise<NoteEntry[]> {
  const keys = (await storage.keys()).filter((k) => parseKey(k))
  const out: NoteEntry[] = []
  for (const key of keys.sort()) {
    const parsed = parseKey(key)
    const value = await storage.get(key)
    if (!parsed || !isNote(value)) continue
    out.push({ key, ...parsed, title: value.title ?? '', length: value.text.length, updatedAt: value.updatedAt })
  }
  return out
}

export async function deleteNote(storage: NoteStorage, scope: NoteScope): Promise<{ key: string; deleted: boolean }> {
  const key = noteKey(scope)
  const had = isNote(await storage.get(key))
  if (had) await storage.delete(key)
  return { key, deleted: had }
}

// Moves a note to another scope, text and all. The destination must be empty: a rebind never
// overwrites text. The old key is removed only after the new one is written.
export async function rebindNote(
  storage: NoteStorage,
  from: NoteScope,
  to: NoteScope,
  terminalTitle?: string
): Promise<{ from: string; to: string }> {
  const fromKey = noteKey(from)
  const toKey = noteKey(to)
  if (fromKey === toKey) throw new NoteError('invalid_params', 'from and to are the same note')
  if (!to.workspaceId || !to.terminalId) throw new NoteError('invalid_params', 'to must name a workspace and a tab')
  const src = await storage.get(fromKey)
  if (!isNote(src)) throw new NoteError('not_found', 'no note to move')
  const dest = await storage.get(toKey)
  if (isNote(dest) && dest.text.trim()) throw new NoteError('conflict', 'the tab already has a note')
  const moved: Note = { ...src }
  if (terminalTitle && terminalTitle.trim()) moved.terminalTitle = terminalTitle.trim().slice(0, 120)
  await storage.set(toKey, moved)
  await storage.delete(fromKey)
  return { from: fromKey, to: toKey }
}

export type TerminalRef = { id: string; title?: string }

// The tab a host reports as active, only when it is one of that payload's terminals. Hosts that
// do not send the field, or send an id the terminal list does not hold, give null.
export function activeTerminalOf(ctx: unknown): string | null {
  const o = ctx && typeof ctx === 'object' ? (ctx as { activeTerminalId?: unknown; terminals?: unknown }) : {}
  const id = o.activeTerminalId
  if (typeof id !== 'string' || !id || !Array.isArray(o.terminals)) return null
  return o.terminals.some((t) => t && (t as TerminalRef).id === id) ? id : null
}
export type AgentRef = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
}

export type TabRow = {
  terminalId: string
  title: string
  kind: 'agent' | 'plain'
  agent: string | null
  state: AgentRef['state'] | null
  hasNote: boolean
  updatedAt: number | null
}
export type OrphanRow = {
  key: string
  terminalId: string
  terminalTitle: string
  title: string
  length: number
  // Text is blank: nothing worth keeping (see cleanEmpty).
  empty: boolean
  updatedAt: number
}
export type ScopeList = {
  workspaceId: string | null
  workspace: { key: string; hasNote: boolean; title: string; updatedAt: number | null }
  tabs: TabRow[]
  orphans: OrphanRow[]
  // False when the terminal list could not be read: orphans are then not computed, so a failed
  // read never makes live notes look orphaned.
  terminalsKnown: boolean
  // The tab whose note the panel opens on (see resolveDefaultTab); null when there are no tabs.
  defaultTab: string | null
  // The terminal the open note sends to (see resolveTarget).
  target: string | null
}

// Which terminal a note sends to. A tab note always sends to its own tab. Any other note
// (workspace, orphan) sends to what was picked for it, then the last tab used in this
// workspace, then the only agent terminal. A candidate that is not a current terminal is skipped.
export function resolveTarget(opts: {
  stored?: string | null
  bound?: string | null
  lastUsed?: string | null
  terminalIds: string[]
  agentTerminalIds: string[]
}): string | null {
  const live = new Set(opts.terminalIds)
  for (const c of [opts.bound, opts.stored, opts.lastUsed]) {
    if (c && live.has(c)) return c
  }
  const agents = [...new Set(opts.agentTerminalIds.filter((id) => live.has(id)))]
  return agents.length === 1 ? agents[0] : null
}

// The tab whose note the panel opens on: the last tab used in this workspace, else the only
// agent terminal, else the first terminal. `terminalIds` is in the order Orca lists them.
export function resolveDefaultTab(opts: {
  lastUsed?: string | null
  terminalIds: string[]
  agentTerminalIds: string[]
}): string | null {
  const live = new Set(opts.terminalIds)
  if (opts.lastUsed && live.has(opts.lastUsed)) return opts.lastUsed
  const agents = [...new Set(opts.agentTerminalIds.filter((id) => live.has(id)))]
  if (agents.length === 1) return agents[0]
  return opts.terminalIds[0] ?? null
}

// Two separate records per workspace: the tab used last (what the panel opens on) and the
// terminal the workspace note sends to. Picking one never moves the other, and neither lives on a
// note, so an empty note can be deleted without losing them.
export const lastTargetKey = (workspaceId: string) => `lastTarget:${workspaceId}`
export const sendToKey = (workspaceId: string) => `sendTo:${workspaceId}`

async function readTerminalId(storage: NoteStorage, key: string): Promise<string | null> {
  const v = (await storage.get(key)) as { terminalId?: unknown } | null
  return v && typeof v.terminalId === 'string' ? v.terminalId : null
}

export async function buildScopeList(
  storage: NoteStorage,
  input: {
    workspaceId: string | null
    terminals: TerminalRef[] | null
    agents: AgentRef[]
    // The tab the panel shows (null for the workspace note); a tab note sends to its own tab.
    boundTerminalId?: string | null
  }
): Promise<ScopeList> {
  const { workspaceId, terminals, agents } = input
  const wsKey = noteKey({ workspaceId })
  const ws = await storage.get(wsKey)
  const workspace = {
    key: wsKey,
    hasNote: isNote(ws) && ws.text.trim().length > 0,
    title: isNote(ws) ? ws.title ?? '' : '',
    updatedAt: isNote(ws) ? ws.updatedAt : null
  }
  const notes = workspaceId ? (await listNotes(storage)).filter((n) => n.scope === 'terminal' && n.workspaceId === workspaceId) : []
  const byTerminal = new Map(notes.map((n) => [n.terminalId as string, n]))

  const agentByTerminal = new Map<string, AgentRef>()
  for (const a of agents) if (a.terminalId) agentByTerminal.set(a.terminalId, a)

  const tabs: TabRow[] = (terminals ?? []).map((t) => {
    const a = agentByTerminal.get(t.id)
    const n = byTerminal.get(t.id)
    return {
      terminalId: t.id,
      title: (t.title && t.title.trim()) || a?.title || n?.title || 'Terminal',
      kind: a ? 'agent' : 'plain',
      agent: a?.agent ?? null,
      state: a?.state ?? null,
      hasNote: !!n && n.length > 0,
      updatedAt: n?.updatedAt ?? null
    }
  })
  // Agent terminals first, each group in the order Orca lists them.
  tabs.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'agent' ? -1 : 1))

  const orphans: OrphanRow[] = []
  if (terminals) {
    const live = new Set(terminals.map((t) => t.id))
    for (const n of notes) {
      if (live.has(n.terminalId as string)) continue
      const v = (await storage.get(n.key)) as Note
      orphans.push({
        key: n.key,
        terminalId: n.terminalId as string,
        terminalTitle: v.terminalTitle ?? '',
        title: n.title,
        length: n.length,
        empty: isEmptyText(v.text),
        updatedAt: n.updatedAt
      })
    }
    orphans.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  const stored = workspaceId ? await readTerminalId(storage, sendToKey(workspaceId)) : null
  const lastUsed = workspaceId ? await readTerminalId(storage, lastTargetKey(workspaceId)) : null
  const target = resolveTarget({
    stored,
    bound: input.boundTerminalId ?? null,
    lastUsed,
    terminalIds: tabs.map((t) => t.terminalId),
    agentTerminalIds: tabs.filter((t) => t.kind === 'agent').map((t) => t.terminalId)
  })
  const defaultTab = resolveDefaultTab({
    lastUsed,
    terminalIds: (terminals ?? []).map((t) => t.id),
    agentTerminalIds: tabs.filter((t) => t.kind === 'agent').map((t) => t.terminalId)
  })
  return { workspaceId, workspace, tabs, orphans, terminalsKnown: terminals !== null, defaultTab, target }
}

// Records a pick. Picking a tab (scope names the tab) records it as the workspace's last used
// tab. Picking a send-to terminal for the workspace note (scope has no tab) records only that.
export async function setTarget(
  storage: NoteStorage,
  scope: NoteScope,
  terminalId: string
): Promise<{ key: string }> {
  if (!scope.workspaceId) throw new NoteError('invalid_params', 'workspaceId is required')
  if (!terminalId) throw new NoteError('invalid_params', 'terminalId is required')
  const key = scope.terminalId ? lastTargetKey(scope.workspaceId) : sendToKey(scope.workspaceId)
  await storage.set(key, { terminalId })
  return { key }
}

// Deletes every blank note of a workspace (tab notes, orphans and the workspace note).
export async function cleanEmpty(storage: NoteStorage, workspaceId: string): Promise<{ deleted: number }> {
  let deleted = 0
  for (const key of await storage.keys()) {
    const parsed = parseKey(key)
    if (!parsed || parsed.workspaceId !== workspaceId) continue
    const v = await storage.get(key)
    if (isNote(v) && isEmptyText(v.text)) {
      await storage.delete(key)
      deleted++
    }
  }
  return { deleted }
}

// ---- insert -----------------------------------------------------------------------------------

// What goes to the terminal: the selection when there is one, else the whole note; one trailing
// newline dropped (the user decides about Enter, not the text). A first `!` would switch Claude
// Code to shell mode and vanish, so exactly that case gets a leading space. null = nothing to send.
export function insertText(selection: unknown, noteText: string | null | undefined): string | null {
  const picked = typeof selection === 'string' && selection.length > 0 ? selection : noteText ?? ''
  if (isEmptyText(picked)) return null
  const text = picked.replace(/\r?\n$/, '')
  return text.startsWith('!') ? ` ${text}` : text
}

// The terminal an insert goes to. A tab note: its own tab, which must still exist. The workspace
// note: its send-to (see resolveTarget). Errors are typed; the panel words them.
export function insertTarget(opts: {
  scope: NoteScope
  sendTo: string | null
  lastUsed: string | null
  terminalIds: string[]
  agentTerminalIds: string[]
}): string {
  if (opts.scope.terminalId) {
    if (opts.terminalIds.includes(opts.scope.terminalId)) return opts.scope.terminalId
    throw new NoteError('target_gone', 'The tab this note belongs to is closed')
  }
  const t = resolveTarget({
    stored: opts.sendTo,
    lastUsed: opts.lastUsed,
    terminalIds: opts.terminalIds,
    agentTerminalIds: opts.agentTerminalIds
  })
  if (!t) throw new NoteError('no_target', 'Pick a terminal to send this note to')
  return t
}

// Turns what terminal.sendText rejects with into a typed NoteError; anything unknown is rethrown.
export function sendError(e: unknown): Error {
  const err = e as { code?: string; message?: string }
  const msg = typeof err?.message === 'string' ? err.message : ''
  if (/outside the active worktree/i.test(msg)) {
    return new NoteError('not_focused_workspace', 'Orca only sends to terminals of the workspace you are looking at')
  }
  if (/not found|no such|unknown terminal|no terminal|gone|closed/i.test(msg)) {
    return new NoteError('target_gone', 'The terminal is closed')
  }
  if (err?.code === 'not_permitted' || err?.code === 'action_failed') return new NoteError('denied', msg || 'Orca refused the send')
  return e instanceof Error ? e : new Error(msg || 'send failed')
}
