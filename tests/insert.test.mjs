import test from 'node:test'
import assert from 'node:assert/strict'
import { hostError, mockHost, mountWorker } from 'orca/testing'
import * as main from '../src/worker.ts'
import { insertText, sendError } from '../src/store.ts'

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
  { terminalId: 't-agent', title: 'Plan', agent: 'claude', state: 'working', stateStartedAt: 1 },
  { terminalId: 't-agent2', title: 'Review', agent: 'codex', state: 'waiting', stateStartedAt: 1 }
]

async function mount(storage = {}, results = {}) {
  return mountWorker(main, {
    host: mockHost({
      storage,
      results: {
        'workspace.readContext': CTX,
        'agents.list': { agents: AGENTS },
        'terminal.sendText': { accepted: true },
        'terminal.focus': { focused: true },
        ...results
      }
    })
  })
}
const code = (c) => (e) => e.code === c
const sent = (w) => w.host.callsOf('terminal.sendText')
const tab = (id) => ({ workspaceId: 'identity:w1', terminalId: id })

// ---- the text that is sent --------------------------------------------------------------------

test('insertText: the selection wins over the note; a blank selection is not replaced by the note', () => {
  assert.equal(insertText('part', 'whole note'), 'part')
  assert.equal(insertText('', 'whole note'), 'whole note')
  assert.equal(insertText(undefined, 'whole note'), 'whole note')
  assert.equal(insertText('  \n', 'whole note'), null)
  assert.equal(insertText(undefined, ''), null)
  assert.equal(insertText(undefined, null), null)
})

test('insertText: drops exactly one trailing newline, keeps inner and leading ones', () => {
  assert.equal(insertText(undefined, 'a\nb\n'), 'a\nb')
  assert.equal(insertText(undefined, 'a\nb\n\n'), 'a\nb\n')
  assert.equal(insertText(undefined, '\na\r\n'), '\na')
  assert.equal(insertText(undefined, 'a\r\nb'), 'a\r\nb')
})

test('insertText: a first "!" gets one leading space, nothing else does', () => {
  assert.equal(insertText(undefined, '!ls -la\nmore'), ' !ls -la\nmore')
  assert.equal(insertText('!x', 'note'), ' !x')
  assert.equal(insertText(undefined, 'hi !there'), 'hi !there')
  assert.equal(insertText(undefined, ' !already'), ' !already')
  assert.equal(insertText(undefined, '\n!late'), '\n!late')
})

// ---- the insert handler -----------------------------------------------------------------------

test('insert: a tab note goes raw to its own tab, no Enter, then focuses it', async () => {
  const w = await mount({ 'note:identity:w1:term:t-agent': { text: '# Plan\n- a\n', updatedAt: 1 } })
  const r = await w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-agent'), submit: false })
  assert.deepEqual(sent(w), [{ terminalId: 't-agent', text: '# Plan\n- a', enter: false }])
  assert.deepEqual(w.host.callsOf('terminal.focus'), [{ terminalId: 't-agent' }])
  assert.deepEqual([r.accepted, r.terminalTitle, r.submitted], [true, 'claude', false])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('insert: submit true sets enter, and a selection replaces the note text', async () => {
  const w = await mount({ 'note:identity:w1:term:t-plain': { text: 'whole note', updatedAt: 1 } })
  const r = await w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-plain'), selection: 'whole', submit: true })
  assert.deepEqual(sent(w), [{ terminalId: 't-plain', text: 'whole', enter: true }])
  assert.equal(r.submitted, true)
  await w.deactivate()
})

test('insert: a "!" note arrives with the leading space', async () => {
  const w = await mount({ 'note:identity:w1:term:t-plain': { text: '!ls', updatedAt: 1 } })
  await w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-plain') })
  assert.equal(sent(w)[0].text, ' !ls')
  await w.deactivate()
})

test('insert: the workspace note goes to its send-to, else the last used tab, else the only agent', async () => {
  const ws = { 'note:identity:w1:ws': { text: 'ws note', updatedAt: 1 } }
  const input = { workspaceId: 'identity:w1', scope: { workspaceId: 'identity:w1' } }
  let w = await mount({ ...ws, 'sendTo:identity:w1': { terminalId: 't-agent2' }, 'lastTarget:identity:w1': { terminalId: 't-plain' } })
  await w.request('insert', input)
  assert.equal(sent(w)[0].terminalId, 't-agent2') // send-to beats last used
  await w.deactivate()

  w = await mount({ ...ws, 'lastTarget:identity:w1': { terminalId: 't-plain' } })
  await w.request('insert', input)
  assert.equal(sent(w)[0].terminalId, 't-plain')
  await w.deactivate()

  w = await mount(ws, { 'agents.list': { agents: [AGENTS[1]] } })
  await w.request('insert', input)
  assert.equal(sent(w)[0].terminalId, 't-agent2')
  await w.deactivate()
})

test('insert: a send-to that no longer exists is skipped', async () => {
  const w = await mount({
    'note:identity:w1:ws': { text: 'x', updatedAt: 1 },
    'sendTo:identity:w1': { terminalId: 'gone' },
    'lastTarget:identity:w1': { terminalId: 't-plain' }
  })
  await w.request('insert', { workspaceId: 'identity:w1', scope: { workspaceId: 'identity:w1' } })
  assert.equal(sent(w)[0].terminalId, 't-plain')
  await w.deactivate()
})

// ---- errors -----------------------------------------------------------------------------------

test('insert: an empty note or a blank selection is `empty` and sends nothing', async () => {
  const w = await mount({ 'note:identity:w1:term:t-plain': { text: 'text', updatedAt: 1 } })
  await assert.rejects(w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-agent') }), code('empty'))
  await assert.rejects(w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-plain'), selection: ' \n' }), code('empty'))
  assert.deepEqual(sent(w), [])
  await w.deactivate()
})

test('insert: another workspace is focused -> not_focused_workspace; nothing is sent or focused', async () => {
  const w = await mount(
    { 'note:identity:w2:ws': { text: 'x', updatedAt: 1 }, 'sendTo:identity:w2': { terminalId: 'tx' } },
    { 'terminal.list': { terminals: [{ id: 'tx' }], truncated: false } }
  )
  await assert.rejects(w.request('insert', { workspaceId: 'identity:w2', scope: { workspaceId: 'identity:w2' } }), code('not_focused_workspace'))
  assert.deepEqual(sent(w), [])
  assert.deepEqual(w.host.callsOf('terminal.focus'), [])
  await w.deactivate()
})

test('insert: no workspace focused -> not_focused_workspace; no workspace id at all -> no_target', async () => {
  const w = await mount({ 'note:identity:w1:ws': { text: 'x', updatedAt: 1 } }, { 'workspace.readContext': null })
  await assert.rejects(w.request('insert', { workspaceId: 'identity:w1', scope: { workspaceId: 'identity:w1' } }), code('not_focused_workspace'))
  await assert.rejects(w.request('insert', { scope: {} }), code('no_target'))
  await w.deactivate()
})

test('insert: the host refusing a send outside the active worktree maps to not_focused_workspace', async () => {
  const w = await mount(
    { 'note:identity:w1:term:t-plain': { text: 'x', updatedAt: 1 } },
    {
      'terminal.sendText': () => {
        throw hostError('action_failed', 'terminal is outside the active worktree')
      }
    }
  )
  await assert.rejects(w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-plain') }), code('not_focused_workspace'))
  assert.deepEqual(w.host.callsOf('terminal.focus'), [])
  await w.deactivate()
})

test('insert: the workspace note with nothing chosen and two agents -> no_target', async () => {
  const w = await mount({ 'note:identity:w1:ws': { text: 'x', updatedAt: 1 } })
  await assert.rejects(w.request('insert', { workspaceId: 'identity:w1', scope: { workspaceId: 'identity:w1' } }), code('no_target'))
  assert.deepEqual(sent(w), [])
  await w.deactivate()
})

test('insert: a tab note whose tab is closed -> target_gone, never sent to another terminal', async () => {
  const w = await mount({
    'note:identity:w1:term:t-closed': { text: 'x', updatedAt: 1 },
    'lastTarget:identity:w1': { terminalId: 't-plain' }
  })
  await assert.rejects(w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-closed') }), code('target_gone'))
  assert.deepEqual(sent(w), [])
  await w.deactivate()
})

test('insert: a terminal.send hook refusal is `denied` and carries the reason', async () => {
  const w = await mount(
    { 'note:identity:w1:term:t-plain': { text: 'x', updatedAt: 1 } },
    {
      'terminal.sendText': () => {
        throw hostError('not_permitted', 'blocked by policy plugin')
      }
    }
  )
  await assert.rejects(
    w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-plain') }),
    (e) => e.code === 'denied' && /blocked by policy plugin/.test(e.message)
  )
  await w.deactivate()
})

test('insert: accepted false is `denied` and does not focus', async () => {
  const w = await mount({ 'note:identity:w1:term:t-plain': { text: 'x', updatedAt: 1 } }, { 'terminal.sendText': { accepted: false } })
  await assert.rejects(w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-plain') }), code('denied'))
  assert.deepEqual(w.host.callsOf('terminal.focus'), [])
  await w.deactivate()
})

test('insert: a failed focus does not fail the insert', async () => {
  const w = await mount(
    { 'note:identity:w1:term:t-plain': { text: 'x', updatedAt: 1 } },
    {
      'terminal.focus': () => {
        throw hostError('unavailable', 'no window')
      }
    }
  )
  const r = await w.request('insert', { workspaceId: 'identity:w1', scope: tab('t-plain') })
  assert.equal(r.accepted, true)
  await w.deactivate()
})

test('sendError: unknown failures are rethrown as they are; a missing terminal is target_gone', () => {
  const e = hostError('timeout', 'slow')
  assert.equal(sendError(e), e)
  assert.equal(sendError(hostError('action_failed', 'terminal not found')).code, 'target_gone')
})

// ---- separate keys, empty notes ---------------------------------------------------------------

test('last used tab and the workspace note send-to are separate keys that never move each other', async () => {
  const w = await mount({})
  await w.request('target.set', { workspaceId: 'identity:w1', terminalId: 't-agent', target: 't-agent' }) // picking a tab
  let s = w.host.data().storage
  assert.deepEqual(s['lastTarget:identity:w1'], { terminalId: 't-agent' })
  assert.equal(s['sendTo:identity:w1'], undefined)
  await w.request('target.set', { workspaceId: 'identity:w1', terminalId: null, target: 't-agent2' }) // picking a send-to
  s = w.host.data().storage
  assert.deepEqual(s['sendTo:identity:w1'], { terminalId: 't-agent2' })
  assert.deepEqual(s['lastTarget:identity:w1'], { terminalId: 't-agent' }) // unchanged
  const r = await w.request('scope.list', { workspaceId: 'identity:w1' })
  assert.equal(r.defaultTab, 't-agent') // the panel still opens on the last used tab
  assert.equal(r.target, 't-agent2') // the workspace note sends to its own pick
  await w.deactivate()
})

test('the send-to survives deleting the (empty) workspace note', async () => {
  const w = await mount({ 'note:identity:w1:ws': { text: 'x', updatedAt: 1 } })
  await w.request('target.set', { workspaceId: 'identity:w1', terminalId: null, target: 't-agent2' })
  await w.request('notes.set', { workspaceId: 'identity:w1', text: '' })
  const s = w.host.data().storage
  assert.equal(s['note:identity:w1:ws'], undefined)
  assert.deepEqual(s['sendTo:identity:w1'], { terminalId: 't-agent2' })
  await w.deactivate()
})

test('saving empty or blank text deletes the key; saving text again recreates it', async () => {
  const w = await mount({ 'note:identity:w1:term:t-plain': { text: 'a', updatedAt: 1, terminalTitle: 'zsh' } })
  const r = await w.request('notes.set', { workspaceId: 'identity:w1', terminalId: 't-plain', text: ' \n ' })
  assert.deepEqual([r.key, r.deleted], ['note:identity:w1:term:t-plain', true])
  assert.equal(w.host.data().storage['note:identity:w1:term:t-plain'], undefined)
  assert.equal((await w.request('notes.get', { workspaceId: 'identity:w1', terminalId: 't-plain' })).note, null)
  await w.request('notes.set', { workspaceId: 'identity:w1', terminalId: 't-plain', text: 'back' })
  assert.equal(w.host.data().storage['note:identity:w1:term:t-plain'].text, 'back')
  await w.deactivate()
})

test('saving empty text for a note that was never stored stores nothing', async () => {
  const w = await mount({})
  await w.request('notes.set', { workspaceId: 'identity:w1', text: '' })
  assert.deepEqual(w.host.data().storage, {})
  await w.deactivate()
})

test('cleanEmpty removes blank notes of one workspace and leaves the rest', async () => {
  const w = await mount({
    'note:identity:w1:term:t-gone': { text: '  ', updatedAt: 1 },
    'note:identity:w1:ws': { text: '', updatedAt: 2 },
    'note:identity:w1:term:t-plain': { text: 'keep', updatedAt: 3 },
    'note:identity:w2:term:t-gone': { text: '', updatedAt: 4 },
    'sendTo:identity:w1': { terminalId: 't-plain' }
  })
  assert.deepEqual(await w.request('notes.cleanEmpty', { workspaceId: 'identity:w1' }), { deleted: 2 })
  assert.deepEqual(Object.keys(w.host.data().storage).sort(), ['note:identity:w1:term:t-plain', 'note:identity:w2:term:t-gone', 'sendTo:identity:w1'])
  await assert.rejects(w.request('notes.cleanEmpty', {}), code('invalid_params'))
  await w.deactivate()
})

test('scope.list marks an empty orphan so the panel can offer the clean up', async () => {
  const w = await mount({
    'note:identity:w1:term:t-gone': { text: '', updatedAt: 1 },
    'note:identity:w1:term:t-gone2': { text: 'real', updatedAt: 2 }
  })
  const r = await w.request('scope.list', { workspaceId: 'identity:w1' })
  assert.deepEqual(r.orphans.map((o) => [o.terminalId, o.empty]).sort(), [['t-gone', true], ['t-gone2', false]])
  await w.deactivate()
})

// ---- opening a tab note from the panel ----------------------------------------------------------

test('tab.open: focuses the tab and answers with its note', async () => {
  const w = await mount({ 'note:identity:w1:term:t-agent': { text: 'plan', updatedAt: 1 } })
  const r = await w.request('tab.open', tab('t-agent'))
  assert.deepEqual(w.host.callsOf('terminal.focus'), [{ terminalId: 't-agent' }])
  assert.equal(r.note.text, 'plan')
  assert.equal(r.focused, true)
  assert.equal(w.host.callsOf('terminal.sendText').length, 0)
  await w.deactivate()
})

test('tab.open: a failed focus still returns the note', async () => {
  const w = await mount({ 'note:identity:w1:term:t-agent': { text: 'plan', updatedAt: 1 } }, {
    'terminal.focus': hostError('action_failed', 'no such terminal')
  })
  const r = await w.request('tab.open', tab('t-agent'))
  assert.equal(r.note.text, 'plan')
  assert.equal(r.focused, false)
  await w.deactivate()
})
