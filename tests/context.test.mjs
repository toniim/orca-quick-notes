import test from 'node:test'
import assert from 'node:assert/strict'
import { hostError, mockHost, mountWorker } from 'orca/testing'
import editor from '../panel/editor-helpers.js'
import * as main from '../src/worker.ts'
import { activeTerminalOf, workspaceKeyOf } from '../src/store.ts'

const RAW = '/home/someone/code/remote-project::feature'
const TERMINALS = [
  { id: 't-plain', title: 'zsh' },
  { id: 't-agent', title: 'claude' }
]
const AGENTS = [{ terminalId: 't-agent', title: 'Plan', agent: 'claude', state: 'working', stateStartedAt: 1 }]

async function mount(ctx, storage = {}, results = {}) {
  return mountWorker(main, {
    host: mockHost({
      storage,
      results: {
        'workspace.readContext': ctx,
        'agents.list': { agents: AGENTS },
        'terminal.sendText': { accepted: true },
        'terminal.focus': { focused: true },
        ...results
      }
    })
  })
}
const ctxOf = (workspaceId, extra = {}) => ({ workspaceId, branch: 'main', displayName: 'Work', terminals: TERMINALS, ...extra })

test('workspaceKeyOf: identity and folder ids are kept, a raw id is hashed, no id falls back to name + branch', () => {
  assert.equal(workspaceKeyOf({ workspaceId: 'identity:abc' }), 'identity:abc')
  assert.equal(workspaceKeyOf({ workspaceId: 'folder:abc' }), 'folder:abc')

  const raw = workspaceKeyOf({ workspaceId: RAW })
  assert.match(raw, /^raw:[0-9a-f]{16}$/)
  assert.equal(raw, workspaceKeyOf({ workspaceId: RAW, displayName: 'renamed' }))
  assert.notEqual(raw, workspaceKeyOf({ workspaceId: `${RAW}2` }))

  const named = workspaceKeyOf({ displayName: 'Work', branch: 'main' })
  assert.match(named, /^name:[0-9a-f]{16}$/)
  assert.notEqual(named, workspaceKeyOf({ displayName: 'Work', branch: 'dev' }))

  assert.equal(workspaceKeyOf(null), null)
  assert.equal(workspaceKeyOf({}), null)
})

test('context.get: a workspace without an identity gets a hashed key; the path never reaches the panel', async () => {
  const w = await mount(ctxOf(RAW))
  const r = await w.request('context.get')
  assert.equal(r.workspaceKey, workspaceKeyOf({ workspaceId: RAW }))
  assert.equal(r.label, 'Work')
  assert.deepEqual(r.terminals, TERMINALS)
  assert.equal(JSON.stringify(r).includes('remote-project'), false)
  assert.equal(JSON.stringify(r).includes('/home/'), false)
  await w.deactivate()
})

test('context.get: an identity workspace keeps its id; nothing focused is the global note', async () => {
  let w = await mount(ctxOf('identity:abc'))
  assert.equal((await w.request('context.get')).workspaceKey, 'identity:abc')
  await w.deactivate()

  w = await mount(null)
  assert.deepEqual(await w.request('context.get'), { workspaceKey: null, label: 'Global note' })
  await w.deactivate()
})

test('context.get: no workspace id at all falls back to the name key and label', async () => {
  const w = await mount({ displayName: 'Work', branch: 'main', terminals: TERMINALS })
  const r = await w.request('context.get')
  assert.equal(r.workspaceKey, workspaceKeyOf({ displayName: 'Work', branch: 'main' }))
  assert.equal(r.label, 'Work')
  await w.deactivate()
})

test('scope.list: a raw-id workspace lists its tabs under the key, agents asked with the real id', async () => {
  const key = workspaceKeyOf({ workspaceId: RAW })
  const w = await mount(ctxOf(RAW), { [`note:${key}:term:t-plain`]: { text: 'tab note', updatedAt: 3 } })
  const r = await w.request('scope.list', { workspaceId: key })
  assert.equal(r.workspaceId, key)
  assert.deepEqual(r.tabs.map((t) => [t.terminalId, t.kind, t.hasNote]), [['t-agent', 'agent', false], ['t-plain', 'plain', true]])
  assert.deepEqual(w.host.callsOf('agents.list'), [{ workspaceId: RAW }])
  assert.equal(JSON.stringify(r).includes('remote-project'), false)
  await w.deactivate()
})

test('scope.list: a key that is no longer the focused workspace reads no terminals', async () => {
  const w = await mount(ctxOf(RAW))
  const r = await w.request('scope.list', { workspaceId: 'raw:0000000000000000' })
  assert.equal(r.terminalsKnown, false)
  assert.deepEqual(r.tabs, [])
  assert.deepEqual(w.host.callsOf('agents.list'), [])
  await w.deactivate()
})

test('insert: a tab note of a raw-id workspace is sent to its tab; a stale key is not_focused_workspace', async () => {
  const key = workspaceKeyOf({ workspaceId: RAW })
  const w = await mount(ctxOf(RAW), { [`note:${key}:term:t-agent`]: { text: '# Plan', updatedAt: 1 }, 'note:raw:0000000000000000:term:t-agent': { text: 'x', updatedAt: 1 } })
  const r = await w.request('insert', { workspaceId: key, scope: { workspaceId: key, terminalId: 't-agent' } })
  assert.deepEqual(w.host.callsOf('terminal.sendText'), [{ terminalId: 't-agent', text: '# Plan', enter: false }])
  assert.equal(r.terminalId, 't-agent')

  await assert.rejects(
    w.request('insert', { workspaceId: 'raw:0000000000000000', scope: { workspaceId: 'raw:0000000000000000', terminalId: 't-agent' } }),
    (e) => e.code === 'not_focused_workspace'
  )
  assert.equal(w.host.callsOf('terminal.sendText').length, 1)
  await w.deactivate()
})

test('notes saved under an identity id by 1.0.0 are still read and listed', async () => {
  const w = await mount(ctxOf('identity:abc'), { 'note:identity:abc:ws': { text: 'old note', updatedAt: 1, title: 'old note' } })
  const key = (await w.request('context.get')).workspaceKey
  assert.equal((await w.request('notes.get', { workspaceId: key })).note.text, 'old note')
  const r = await w.request('scope.list', { workspaceId: key })
  assert.equal(r.workspace.hasNote, true)
  await w.deactivate()
})

// ---- tabs of a workspace on a paired server ----------------------------------------------------

const notFound = () => {
  throw hostError('action_failed', 'no workspace has this id')
}

test('context.get: no terminals and agents.list "no workspace has this id" marks the tabs as unavailable (remote-host)', async () => {
  const w = await mount(ctxOf('identity:remote', { terminals: [] }), {}, { 'agents.list': notFound })
  const r = await w.request('context.get')
  assert.equal(r.tabsUnavailable, 'remote-host')
  assert.equal(r.workspaceKey, 'identity:remote')
  await w.deactivate()
})

test('context.get: a raw selector_not_found code is accepted as the same state', async () => {
  const w = await mount(ctxOf('identity:remote', { terminals: [] }), {}, {
    'agents.list': () => {
      throw hostError('selector_not_found', 'no workspace has this id')
    }
  })
  assert.equal((await w.request('context.get')).tabsUnavailable, 'remote-host')
  await w.deactivate()
})

test('context.get: an empty local workspace is not marked; neither is any other error, including another action_failed', async () => {
  let w = await mount(ctxOf('identity:local', { terminals: [] }), {}, {
    'agents.list': () => {
      throw hostError('action_failed', 'something else broke')
    }
  })
  assert.equal('tabsUnavailable' in (await w.request('context.get')), false)
  await w.deactivate()

  w = await mount(ctxOf('identity:local', { terminals: [] }))
  assert.equal('tabsUnavailable' in (await w.request('context.get')), false)
  await w.deactivate()

  w = await mount(ctxOf('identity:local', { terminals: [] }), {}, {
    'agents.list': () => {
      throw hostError('unavailable', 'no window')
    }
  })
  assert.equal('tabsUnavailable' in (await w.request('context.get')), false)
  await w.deactivate()
})

test('context.get: the state is cleared when focus moves to a workspace with tabs, and the probe runs once per focus', async () => {
  let ctx = ctxOf('identity:remote', { terminals: [] })
  const w = await mount(null, {}, { 'workspace.readContext': () => ctx, 'agents.list': notFound })
  await w.request('context.get')
  await w.request('context.get')
  await w.request('scope.list', { workspaceId: 'identity:remote' })
  assert.equal(w.host.callsOf('agents.list').length, 1)
  assert.equal(w.logs.some((l) => /agents\.list failed/.test(l)), false)

  ctx = ctxOf('identity:local')
  assert.equal('tabsUnavailable' in (await w.request('context.get')), false)

  ctx = ctxOf('identity:remote', { terminals: [] })
  assert.equal((await w.request('context.get')).tabsUnavailable, 'remote-host')
  await w.deactivate()
})

test('panel: tabsNotice gives the line for remote-host only', () => {
  assert.equal(
    editor.tabsNotice('remote-host'),
    'Tabs of workspaces on a paired Orca server are not visible to plugins yet. The workspace note works.'
  )
  assert.equal(editor.tabsNotice(undefined), '')
  assert.equal(editor.tabsNotice(null), '')
  assert.equal(editor.tabsNotice('other'), '')
})

test('activeTerminalOf: an id that is one of the terminals is kept; absent, unknown or malformed gives null', () => {
  assert.equal(activeTerminalOf({ terminals: TERMINALS, activeTerminalId: 't-agent' }), 't-agent')
  assert.equal(activeTerminalOf({ terminals: TERMINALS }), null)
  assert.equal(activeTerminalOf({ terminals: TERMINALS, activeTerminalId: 'gone' }), null)
  assert.equal(activeTerminalOf({ terminals: TERMINALS, activeTerminalId: 5 }), null)
  assert.equal(activeTerminalOf({ activeTerminalId: 't-agent' }), null)
  assert.equal(activeTerminalOf(null), null)
})
