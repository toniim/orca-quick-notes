import test from 'node:test'
import assert from 'node:assert/strict'
import { mockHost, mountWorker } from 'orca/testing'
import * as main from '../src/worker.ts'
import { resolveDefaultTab, resolveTarget } from '../src/store.ts'

const CTX = {
  workspaceId: 'identity:w1',
  branch: 'main',
  displayName: 'Work',
  terminals: [
    { id: 't-plain', title: 'zsh' },
    { id: 't-agent', title: 'claude' },
    { id: 't-agent2', title: 'codex' }
  ]
}
const AGENTS = [
  { terminalId: 't-agent', title: 'Plan the thing', agent: 'claude', state: 'working', stateStartedAt: 1 },
  { terminalId: 't-agent2', title: 'Review', agent: 'codex', state: 'blocked', stateStartedAt: 1 }
]

async function mount(storage = {}, results = {}) {
  return mountWorker(main, {
    host: mockHost({
      storage,
      results: { 'workspace.readContext': CTX, 'agents.list': { agents: AGENTS }, ...results }
    })
  })
}

test('scope.list: workspace note, tab notes present, agents first, orphan for a gone tab', async () => {
  const w = await mount({
    'note:identity:w1:ws': { text: '# Plan', updatedAt: 5, title: 'Plan' },
    'note:identity:w1:term:t-plain': { text: 'plain note', updatedAt: 6, terminalTitle: 'zsh' },
    'note:identity:w1:term:t-gone': { text: 'old words', updatedAt: 7, title: 'old words', terminalTitle: 'Old agent' },
    'note:identity:w2:term:t-other': { text: 'other workspace', updatedAt: 8 }
  })
  const r = await w.request('scope.list', { workspaceId: 'identity:w1' })
  assert.equal(r.workspace.hasNote, true)
  assert.deepEqual(r.tabs.map((t) => [t.terminalId, t.kind, t.state, t.hasNote]), [
    ['t-agent', 'agent', 'working', false],
    ['t-agent2', 'agent', 'blocked', false],
    ['t-plain', 'plain', null, true]
  ])
  assert.deepEqual(r.orphans.map((o) => [o.terminalId, o.terminalTitle, o.title, o.updatedAt]), [
    ['t-gone', 'Old agent', 'old words', 7]
  ])
  assert.equal(r.terminalsKnown, true)
  await w.deactivate()
})

test('scope.list: a failed terminal read lists no orphans', async () => {
  const w = await mount(
    { 'note:identity:w9:term:t1': { text: 'keep me', updatedAt: 1 } },
    { 'workspace.readContext': null, 'terminal.list': { terminals: [], truncated: true } }
  )
  const r = await w.request('scope.list', { workspaceId: 'identity:w9' })
  assert.equal(r.terminalsKnown, false)
  assert.deepEqual(r.orphans, [])
  await w.deactivate()
})

test('scope.list: a non-focused workspace reads its tabs from terminal.list', async () => {
  const w = await mount(
    { 'note:identity:w9:term:t1': { text: 'x', updatedAt: 1 } },
    { 'terminal.list': { terminals: [{ id: 't1', title: 'shell' }], truncated: false } }
  )
  const r = await w.request('scope.list', { workspaceId: 'identity:w9' })
  assert.deepEqual(r.tabs.map((t) => t.terminalId), ['t1'])
  assert.deepEqual(r.orphans, [])
  await w.deactivate()
})

test('rebind moves the text to the new key and removes the old key', async () => {
  const w = await mount({
    'note:identity:w1:term:t-gone': { text: 'keep this', updatedAt: 7, title: 'keep this', terminalTitle: 'Old' }
  })
  const r = await w.request('notes.rebind', {
    from: { workspaceId: 'identity:w1', terminalId: 't-gone' },
    to: { workspaceId: 'identity:w1', terminalId: 't-agent' },
    terminalTitle: 'claude'
  })
  assert.deepEqual(r, { from: 'note:identity:w1:term:t-gone', to: 'note:identity:w1:term:t-agent' })
  const s = w.host.data().storage
  assert.equal(s['note:identity:w1:term:t-gone'], undefined)
  assert.equal(s['note:identity:w1:term:t-agent'].text, 'keep this')
  assert.equal(s['note:identity:w1:term:t-agent'].terminalTitle, 'claude')
  await w.deactivate()
})

test('rebind refuses to overwrite a tab that already has text, and loses nothing', async () => {
  const w = await mount({
    'note:identity:w1:term:t-gone': { text: 'orphan text', updatedAt: 1 },
    'note:identity:w1:term:t-agent': { text: 'live text', updatedAt: 2 }
  })
  await assert.rejects(
    w.request('notes.rebind', { from: { workspaceId: 'identity:w1', terminalId: 't-gone' }, to: { workspaceId: 'identity:w1', terminalId: 't-agent' } }),
    /already has a note/
  )
  const s = w.host.data().storage
  assert.equal(s['note:identity:w1:term:t-gone'].text, 'orphan text')
  assert.equal(s['note:identity:w1:term:t-agent'].text, 'live text')
  await w.deactivate()
})

test('rebind onto an empty tab note replaces it', async () => {
  const w = await mount({
    'note:identity:w1:term:t-gone': { text: 'orphan text', updatedAt: 1 },
    'note:identity:w1:term:t-agent': { text: '  ', updatedAt: 2 }
  })
  await w.request('notes.rebind', { from: { workspaceId: 'identity:w1', terminalId: 't-gone' }, to: { workspaceId: 'identity:w1', terminalId: 't-agent' } })
  assert.equal(w.host.data().storage['note:identity:w1:term:t-agent'].text, 'orphan text')
  await w.deactivate()
})

test('delete removes only the named note; a missing note reports deleted false', async () => {
  const w = await mount({
    'note:identity:w1:term:t-gone': { text: 'bye', updatedAt: 1 },
    'note:identity:w1:ws': { text: 'stay', updatedAt: 2 }
  })
  assert.deepEqual(await w.request('notes.delete', { workspaceId: 'identity:w1', terminalId: 't-gone' }), {
    key: 'note:identity:w1:term:t-gone',
    deleted: true
  })
  assert.deepEqual(Object.keys(w.host.data().storage), ['note:identity:w1:ws'])
  assert.equal((await w.request('notes.delete', { workspaceId: 'identity:w1', terminalId: 't-gone' })).deleted, false)
  await w.deactivate()
})

test('saving text keeps the tab title; the title updates when given', async () => {
  const w = await mount({ 'note:identity:w1:term:t1': { text: 'a', updatedAt: 1, terminalTitle: 'shell' } })
  await w.request('notes.set', { workspaceId: 'identity:w1', terminalId: 't1', text: 'ab' })
  let n = w.host.data().storage['note:identity:w1:term:t1']
  assert.deepEqual([n.text, n.terminalTitle], ['ab', 'shell'])
  await w.request('notes.set', { workspaceId: 'identity:w1', terminalId: 't1', text: 'abc', terminalTitle: 'renamed' })
  n = w.host.data().storage['note:identity:w1:term:t1']
  assert.equal(n.terminalTitle, 'renamed')
  await w.deactivate()
})

test('resolveTarget: a tab note sends to its own tab; others use picked, last used, only agent', () => {
  const base = { terminalIds: ['a', 'b', 'c'], agentTerminalIds: ['a', 'b'] }
  assert.equal(resolveTarget({ ...base, stored: 'c', bound: 'a', lastUsed: 'b' }), 'a') // bound wins over a stale pick
  assert.equal(resolveTarget({ ...base, stored: 'c', lastUsed: 'b' }), 'c')
  assert.equal(resolveTarget({ ...base, lastUsed: 'b' }), 'b')
  assert.equal(resolveTarget({ terminalIds: ['a', 'c'], agentTerminalIds: ['a'] }), 'a')
  assert.equal(resolveTarget(base), null) // two agents, nothing chosen
  assert.equal(resolveTarget({ ...base, stored: 'zz', bound: 'zz', lastUsed: 'b' }), 'b') // gone terminals skipped
})

test('resolveDefaultTab: last used tab, else the only agent, else the first terminal', () => {
  const ids = ['p', 'a1', 'a2']
  assert.equal(resolveDefaultTab({ lastUsed: 'a2', terminalIds: ids, agentTerminalIds: ['a1', 'a2'] }), 'a2')
  assert.equal(resolveDefaultTab({ lastUsed: 'gone', terminalIds: ids, agentTerminalIds: ['a1'] }), 'a1')
  assert.equal(resolveDefaultTab({ terminalIds: ids, agentTerminalIds: ['a1', 'a2'] }), 'p') // two agents: first terminal
  assert.equal(resolveDefaultTab({ terminalIds: ['p'], agentTerminalIds: [] }), 'p')
  assert.equal(resolveDefaultTab({ terminalIds: [], agentTerminalIds: [] }), null)
})

test('scope.list reports the default tab and the send-to terminal through storage', async () => {
  // one agent terminal -> it is the default tab
  let w = await mount({}, { 'agents.list': { agents: [AGENTS[0]] } })
  let r = await w.request('scope.list', { workspaceId: 'identity:w1' })
  assert.equal(r.defaultTab, 't-agent')
  assert.equal(r.target, 't-agent')
  await w.deactivate()
  // two agents, nothing used yet -> first terminal Orca lists; the workspace note has no target
  w = await mount({})
  r = await w.request('scope.list', { workspaceId: 'identity:w1' })
  assert.equal(r.defaultTab, 't-plain')
  assert.equal(r.target, null)
  // selecting a tab records it as last used: it becomes the default and the workspace note's target
  await w.request('target.set', { workspaceId: 'identity:w1', terminalId: 't-agent2', target: 't-agent2' })
  r = await w.request('scope.list', { workspaceId: 'identity:w1' })
  assert.equal(r.defaultTab, 't-agent2')
  assert.equal(r.target, 't-agent2')
  // a tab note sends to its own tab whatever was used last
  assert.equal((await w.request('scope.list', { workspaceId: 'identity:w1', terminalId: 't-plain' })).target, 't-plain')
  await w.deactivate()
})

test('target.set for the workspace note stores its send-to on its own key, not on any note', async () => {
  const w = await mount({ 'note:identity:w1:ws': { text: 'x', updatedAt: 1 } })
  await w.request('target.set', { workspaceId: 'identity:w1', target: 't-agent' })
  const s = w.host.data().storage
  assert.deepEqual(s['sendTo:identity:w1'], { terminalId: 't-agent' })
  assert.equal(s['note:identity:w1:ws'].target, undefined)
  assert.equal(s['lastTarget:identity:w1'], undefined)
  await w.deactivate()
})

test('selecting a tab records last used and creates no note', async () => {
  const w = await mount({})
  await w.request('target.set', { workspaceId: 'identity:w1', terminalId: 't-agent', target: 't-agent' })
  assert.deepEqual(w.host.data().storage, { 'lastTarget:identity:w1': { terminalId: 't-agent' } })
  await w.deactivate()
})
