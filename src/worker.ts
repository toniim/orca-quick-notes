import { execFile } from 'node:child_process'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  NoteError,
  activeTerminalOf,
  buildScopeList,
  cleanEmpty,
  deleteNote,
  getNote,
  insertTarget,
  insertText,
  lastTargetKey,
  listNotes,
  rebindNote,
  sendError,
  sendToKey,
  setNote,
  setTarget,
  workspaceKeyOf
} from './store.ts'
import type { AgentRef, NoteScope, TerminalRef } from './store.ts'

// Opens the panel through the CLI, as the post-it plugin does: `orca plugin open` only changes what
// Orca shows and never takes window focus. The key is `local.<id>` for a dev folder, `<id>` installed.
const PLUGIN_IDS = ['local.quick-notes', 'quick-notes']
const ORCA_BINS = ['orca', '/usr/local/bin/orca']

function runOrca(args: string[]): Promise<boolean> {
  const attempt = (i: number): Promise<boolean> =>
    new Promise((resolve) => {
      execFile(ORCA_BINS[i], args, { timeout: 15000, windowsHide: true }, (error) => {
        if (!error) return resolve(true)
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' && i + 1 < ORCA_BINS.length) return resolve(attempt(i + 1))
        resolve(false)
      })
    })
  return attempt(0)
}

async function openPanel(): Promise<boolean> {
  for (const id of PLUGIN_IDS) {
    if (await runOrca(['plugin', 'open', id, '--panel', 'quick-notes'])) return true
  }
  return false
}

type Obj = Record<string, unknown>
const asObj = (input: unknown): Obj => (input && typeof input === 'object' ? (input as Obj) : {})
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

function scopeOf(input: unknown, key?: string): NoteScope {
  const o = key ? asObj(asObj(input)[key]) : asObj(input)
  return { workspaceId: str(o.workspaceId), terminalId: str(o.terminalId) }
}

export default function activate(orca: OrcaWorkerApi): void {
  const storage = orca.storage as unknown as Parameters<typeof getNote>[0]

  // The focused workspace, as the worker sees it. Orca gives panels no id for a workspace without
  // an identity (the raw id embeds its path), so the worker owns the context: the panel gets a
  // workspace key and a label, and the worker keeps the key -> real id pair of the current focus.
  type Focus = { key: string; realId: string | null; label: string; terminals: TerminalRef[]; activeTerminalId: string | null }
  let focus: Focus | null = null

  async function readFocus(): Promise<Focus | null> {
    try {
      const ctx = await orca.host.call('workspace.readContext')
      const key = workspaceKeyOf(ctx)
      if (!ctx || !key) {
        focus = null
        return null
      }
      const terminals: TerminalRef[] = Array.isArray(ctx.terminals) ? ctx.terminals : []
      focus = {
        key,
        realId: typeof ctx.workspaceId === 'string' && ctx.workspaceId ? ctx.workspaceId : null,
        label: str(ctx.displayName) ?? str(ctx.branch) ?? 'Workspace',
        terminals,
        // Newer hosts may send the tab the user is looking at; older ones do not.
        activeTerminalId: activeTerminalOf(ctx)
      }
      return focus
    } catch (e) {
      orca.log(`readContext failed: ${(e as Error).message}`)
      return null
    }
  }

  // identity: and folder: keys are the real id. Any other key only exists for the focused
  // workspace; a stale key (focus moved on) resolves to null.
  async function realIdOf(key: string): Promise<string | null> {
    if (key.startsWith('identity:') || key.startsWith('folder:')) return key
    const f = focus?.key === key ? focus : await readFocus()
    return f && f.key === key ? f.realId : null
  }

  // The terminals of a workspace: the focused one answers from its context, any other from
  // terminal.list. null when neither can be read (or the list is cut short), so the caller
  // never takes a failed read for "every tab is gone".
  async function terminalsOf(key: string): Promise<TerminalRef[] | null> {
    const f = await readFocus()
    if (f && f.key === key) return f.terminals
    const realId = await realIdOf(key)
    if (!realId) return null
    try {
      const r = await orca.host.call('terminal.list', { workspaceId: realId })
      return r.truncated ? null : r.terminals
    } catch (e) {
      orca.log(`terminal.list failed: ${(e as Error).message}`)
      return null
    }
  }

  // A workspace hosted by a paired Orca server is unknown to this Orca's runtime: its context has
  // no terminals and agents.list answers "no workspace has this id". Known per focus key, so the probe and
  // its log line do not repeat on every poll. Cleared when tabs show up or the focus moves.
  let remoteHost: { key: string; remote: boolean } | null = null
  // Orca maps the runtime's selector_not_found to action_failed + this message before the plugin sees it;
  // the raw code is accepted as well in case a host passes it through.
  const isNotFound = (e: unknown): boolean => {
    const err = e as { code?: string; message?: string } | null
    return err?.code === 'selector_not_found' || (err?.code === 'action_failed' && err.message === 'no workspace has this id')
  }

  async function agentsOf(key: string): Promise<AgentRef[]> {
    if (remoteHost?.key === key && remoteHost.remote) return []
    const realId = await realIdOf(key)
    if (!realId) return []
    try {
      return (await orca.host.call('agents.list', { workspaceId: realId })).agents
    } catch (e) {
      if (!isNotFound(e)) orca.log(`agents.list failed: ${(e as Error).message}`)
      return []
    }
  }

  async function tabsUnavailableOf(f: Focus): Promise<'remote-host' | null> {
    if (f.terminals.length > 0 || !f.realId) {
      remoteHost = null
      return null
    }
    if (remoteHost?.key !== f.key) {
      try {
        await orca.host.call('agents.list', { workspaceId: f.realId })
        remoteHost = { key: f.key, remote: false }
      } catch (e) {
        if (isNotFound(e)) remoteHost = { key: f.key, remote: true }
        else orca.log(`agents.list failed: ${(e as Error).message}`)
      }
    }
    return remoteHost?.key === f.key && remoteHost.remote ? 'remote-host' : null
  }

  // What the panel reads on start and after every workspace.changed: the key that names the
  // focused workspace in every other call, its label, and its terminals. Never the raw id.
  orca.panels.handle('context.get', async () => {
    const f = await readFocus()
    if (!f) {
      remoteHost = null
      return { workspaceKey: null, label: 'Global note' }
    }
    const tabsUnavailable = await tabsUnavailableOf(f)
    return {
      workspaceKey: f.key,
      label: f.label,
      terminals: f.terminals,
      ...(f.activeTerminalId ? { activeTerminalId: f.activeTerminalId } : {}),
      ...(tabsUnavailable ? { tabsUnavailable } : {})
    }
  })

  // From here on, `workspaceId` in a panel request carries the workspace key.
  orca.panels.handle('notes.get', (input) => getNote(storage, scopeOf(input)))

  // The user clicked a tab note: show that tab in Orca, then answer with the note. A failed
  // focus never blocks opening the note.
  orca.panels.handle('tab.open', async (input) => {
    const scope = scopeOf(input)
    const terminalId = scope.terminalId
    if (!terminalId) throw new NoteError('no_target', 'terminalId is required')
    let focused = false
    try {
      focused = (await orca.host.call('terminal.focus', { terminalId })).focused !== false
    } catch (e) {
      orca.log(`terminal.focus failed: ${(e as Error).message}`)
    }
    return { ...(await getNote(storage, scope)), focused }
  })

  orca.panels.handle('notes.set', (input) => {
    const o = asObj(input)
    return setNote(storage, scopeOf(input), { text: o.text, caret: o.caret, title: o.title, terminalTitle: o.terminalTitle })
  })

  orca.panels.handle('notes.list', async () => ({ notes: await listNotes(storage) }))

  orca.panels.handle('notes.delete', (input) => deleteNote(storage, scopeOf(input)))

  orca.panels.handle('notes.rebind', (input) => {
    const o = asObj(input)
    return rebindNote(storage, scopeOf(input, 'from'), scopeOf(input, 'to'), typeof o.terminalTitle === 'string' ? o.terminalTitle : undefined)
  })

  orca.panels.handle('scope.list', async (input) => {
    const workspaceId = str(asObj(input).workspaceId)
    if (!workspaceId) return buildScopeList(storage, { workspaceId: null, terminals: [], agents: [] })
    const [terminals, agents] = await Promise.all([terminalsOf(workspaceId), agentsOf(workspaceId)])
    return buildScopeList(storage, {
      workspaceId,
      terminals,
      agents,
      boundTerminalId: str(asObj(input).terminalId)
    })
  })

  orca.panels.handle('target.set', (input) => {
    const o = asObj(input)
    return setTarget(storage, scopeOf(input), str(o.target) ?? '')
  })

  orca.panels.handle('notes.cleanEmpty', (input) => {
    const workspaceId = str(asObj(input).workspaceId)
    if (!workspaceId) throw new NoteError('invalid_params', 'workspaceId is required')
    return cleanEmpty(storage, workspaceId)
  })

  // Types a note (or the selected part of it) into a terminal of the focused workspace. Raw text,
  // no bracketed paste: Claude Code folds a paste into a placeholder, and CRLF would submit early.
  orca.panels.handle('insert', async (input) => {
    const o = asObj(input)
    const scope = o.scope && typeof o.scope === 'object' ? scopeOf(input, 'scope') : scopeOf(input)
    const workspaceId = scope.workspaceId ?? str(o.workspaceId)
    if (!workspaceId) throw new NoteError('no_target', 'No workspace is focused')
    scope.workspaceId = workspaceId

    const { note } = await getNote(storage, scope)
    const text = insertText(o.selection, note?.text)
    if (text === null) throw new NoteError('empty', 'Nothing to insert')

    // Orca refuses sends to a workspace that is not the focused one; say so before trying.
    if ((await readFocus())?.key !== workspaceId) {
      throw new NoteError('not_focused_workspace', 'Orca only sends to terminals of the workspace you are looking at')
    }

    const terminals = await terminalsOf(workspaceId)
    if (!terminals) throw new NoteError('no_target', 'Could not read this workspace\'s terminals')
    const agents = await agentsOf(workspaceId)
    const terminalId = insertTarget({
      scope,
      sendTo: await readId(sendToKey(workspaceId)),
      lastUsed: await readId(lastTargetKey(workspaceId)),
      terminalIds: terminals.map((t) => t.id),
      agentTerminalIds: agents.filter((a) => a.terminalId).map((a) => a.terminalId as string)
    })

    let accepted = false
    try {
      accepted = (await orca.host.call('terminal.sendText', { terminalId, text, enter: o.submit === true })).accepted
    } catch (e) {
      throw sendError(e)
    }
    if (!accepted) throw new NoteError('denied', 'Orca did not accept the text')

    // Bring the terminal forward so the user sees the draft. A failed focus never fails the insert.
    try {
      await orca.host.call('terminal.focus', { terminalId })
    } catch (e) {
      orca.log(`terminal.focus failed: ${(e as Error).message}`)
    }
    const terminalTitle = terminals.find((t) => t.id === terminalId)?.title ?? ''
    return { accepted: true, terminalId, terminalTitle, submitted: o.submit === true, length: text.length }
  })

  async function readId(key: string): Promise<string | null> {
    const v = (await storage.get(key)) as { terminalId?: unknown } | null
    return v && typeof v.terminalId === 'string' ? v.terminalId : null
  }

  // "Quick Notes: Open" (Mod+Alt+J): show the panel, then ask it to focus the editor. The flag
  // covers a panel that was closed and mounts after the post.
  let focusPending = false
  orca.commands.register('quicknotes.open', async () => {
    focusPending = true
    const opened = await openPanel()
    orca.panels.post('focus.editor', {})
    return opened ? 'Opened Quick Notes.' : 'Could not open the panel: select the Quick Notes tab in the right sidebar.'
  })
  orca.panels.handle('focus.pending', () => {
    const was = focusPending
    focusPending = false
    return { pending: was }
  })

  // Panel preference: Edit or Preview.
  orca.panels.handle('prefs.get', async () => {
    const v = (await orca.storage.get('prefs')) as { mode?: string; scopesOpen?: boolean } | null
    return { mode: v?.mode === 'preview' ? 'preview' : 'edit', scopesOpen: v?.scopesOpen !== false }
  })
  orca.panels.handle('prefs.set', async (input) => {
    const prev = ((await orca.storage.get('prefs')) as { mode?: string; scopesOpen?: boolean } | null) ?? {}
    const o = asObj(input)
    const next = {
      mode: o.mode === undefined ? (prev.mode === 'preview' ? 'preview' : 'edit') : o.mode === 'preview' ? 'preview' : 'edit',
      scopesOpen: o.scopesOpen === undefined ? prev.scopesOpen !== false : o.scopesOpen !== false
    }
    await orca.storage.set('prefs', next)
    return next
  })
}

export async function deactivate(): Promise<void> {}
