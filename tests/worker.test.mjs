import test from 'node:test'
import assert from 'node:assert/strict'
import { mockHost, mountWorker } from 'orca/testing'
import * as main from '../src/worker.ts'
import { MAX_TEXT_CHARS, deriveTitle, noteKey, parseKey } from '../src/store.ts'

async function mount(storage = {}) {
  return mountWorker(main, { host: mockHost({ storage }) })
}

test('set then get round-trips a workspace note under note:<id>:ws', async () => {
  const w = await mount()
  const r = await w.request('notes.set', { workspaceId: 'w1', text: '# Plan\n- a', caret: 4 })
  assert.equal(r.key, 'note:w1:ws')
  const stored = w.host.data().storage['note:w1:ws']
  assert.equal(stored.text, '# Plan\n- a')
  assert.equal(stored.title, 'Plan')
  assert.equal(stored.caret, 4)
  assert.equal(typeof stored.updatedAt, 'number')
  const got = await w.request('notes.get', { workspaceId: 'w1' })
  assert.equal(got.note.text, '# Plan\n- a')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('notes are separate per workspace; unknown scope reads null', async () => {
  const w = await mount()
  await w.request('notes.set', { workspaceId: 'w1', text: 'one' })
  await w.request('notes.set', { workspaceId: 'w2', text: 'two' })
  assert.equal((await w.request('notes.get', { workspaceId: 'w1' })).note.text, 'one')
  assert.equal((await w.request('notes.get', { workspaceId: 'w2' })).note.text, 'two')
  assert.equal((await w.request('notes.get', { workspaceId: 'w3' })).note, null)
  await w.deactivate()
})

test('no workspace falls back to note:global', async () => {
  const w = await mount()
  const r = await w.request('notes.set', { workspaceId: null, text: 'g' })
  assert.equal(r.key, 'note:global')
  assert.equal((await w.request('notes.get', {})).note.text, 'g')
  await w.deactivate()
})

test('list returns every note with scope and length, ignoring other keys', async () => {
  const w = await mount({ prefs: { mode: 'edit' }, 'note:x:term:t9': { text: 'term', updatedAt: 1 } })
  await w.request('notes.set', { workspaceId: 'w1', text: 'abc' })
  await w.request('notes.set', { text: 'g' })
  const { notes } = await w.request('notes.list')
  assert.deepEqual(
    notes.map((n) => [n.key, n.scope, n.length]),
    [['note:global', 'global', 1], ['note:w1:ws', 'workspace', 3], ['note:x:term:t9', 'terminal', 4]]
  )
  await w.deactivate()
})

test('rejects non-string text and text over the cap', async () => {
  const w = await mount()
  await assert.rejects(w.request('notes.set', { workspaceId: 'w1', text: 5 }), /text must be a string/)
  await assert.rejects(w.request('notes.set', { workspaceId: 'w1', text: 'x'.repeat(MAX_TEXT_CHARS + 1) }), /over/)
  assert.deepEqual(w.host.data().storage, {})
  await w.deactivate()
})

test('stores a 200 KB note intact', async () => {
  const w = await mount()
  const text = 'line of plan text\n'.repeat(Math.ceil(200_000 / 18)).slice(0, 200_000)
  await w.request('notes.set', { workspaceId: 'w1', text })
  assert.equal((await w.request('notes.get', { workspaceId: 'w1' })).note.text.length, 200_000)
  await w.deactivate()
})

test('prefs default to edit and persist preview', async () => {
  const w = await mount()
  assert.equal((await w.request('prefs.get')).mode, 'edit')
  await w.request('prefs.set', { mode: 'preview' })
  assert.equal((await w.request('prefs.get')).mode, 'preview')
  await w.deactivate()
})

test('key helpers cover the terminal scope', () => {
  assert.equal(noteKey({ workspaceId: 'w', terminalId: 't' }), 'note:w:term:t')
  assert.deepEqual(parseKey('note:w:term:t'), { scope: 'terminal', workspaceId: 'w', terminalId: 't' })
  assert.equal(parseKey('prefs'), null)
  assert.equal(deriveTitle('\n\n- [ ] first item\nmore'), 'first item')
})
