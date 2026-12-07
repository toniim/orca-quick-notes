import test from 'node:test'
import assert from 'node:assert/strict'
import helpers from '../panel/editor-helpers.js'

const { onEnter, onTab, applyEdit } = helpers

// Runs an edit against text with the caret written as "|" (or a selection as "«" and "»").
function run(fn, marked, ...rest) {
  let start, end, text
  if (marked.includes('«')) {
    start = marked.indexOf('«')
    text = marked.replace('«', '')
    end = text.indexOf('»')
    text = text.replace('»', '')
  } else {
    start = end = marked.indexOf('|')
    text = marked.replace('|', '')
  }
  const edit = fn(text, start, end, ...rest)
  if (!edit) return null
  const next = applyEdit(text, edit)
  const sel = edit.selEnd > edit.selStart
  return next.slice(0, edit.selStart) + (sel ? '«' : '|') + next.slice(edit.selStart, edit.selEnd) + (sel ? '»' : '') + next.slice(edit.selEnd)
}

test('Enter continues dash, star and numbered lists', () => {
  assert.equal(run(onEnter, '- one|'), '- one\n- |')
  assert.equal(run(onEnter, '* one|'), '* one\n* |')
  assert.equal(run(onEnter, '1. one|'), '1. one\n2. |')
  assert.equal(run(onEnter, '9. nine|'), '9. nine\n10. |')
})

test('Enter continues a task list with an empty box and keeps indent', () => {
  assert.equal(run(onEnter, '- [x] done|'), '- [x] done\n- [ ] |')
  assert.equal(run(onEnter, '  - [ ] sub|'), '  - [ ] sub\n  - [ ] |')
})

test('Enter in the middle of an item moves the rest to the new item', () => {
  assert.equal(run(onEnter, '- ab|cd'), '- ab\n- |cd')
})

test('Enter on an empty item ends the list', () => {
  assert.equal(run(onEnter, '- one\n- |'), '- one\n|')
  assert.equal(run(onEnter, '1. one\n2. |'), '1. one\n|')
  assert.equal(run(onEnter, '- [ ] |'), '|')
})

test('Enter falls through on plain lines, in the marker, and with a selection', () => {
  assert.equal(onEnter('plain', 5, 5), null)
  assert.equal(onEnter('- item', 1, 1), null)
  assert.equal(onEnter('- item', 2, 4), null)
})

test('Tab and Shift+Tab indent and outdent every selected line', () => {
  assert.equal(run(onTab, '«- a\n- b»', false), '«  - a\n  - b»')
  assert.equal(run(onTab, '«  - a\n  - b»', true), '«- a\n- b»')
  assert.equal(run(onTab, '- a\n«- b\n- c»\n- d', false), '- a\n«  - b\n  - c»\n- d')
})

test('Tab on a list line indents it and keeps the caret; on text it inserts two spaces', () => {
  assert.equal(run(onTab, '- a|b', false), '  - a|b')
  assert.equal(run(onTab, 'x|y', false), 'x  |y')
  assert.equal(onTab('xy', 1, 1, true), null)
})

test('Shift+Tab with nothing to remove changes nothing', () => {
  assert.equal(onTab('- a\n- b', 0, 7, true), null)
})

test('plainJson drops undefined fields and keeps null, so the host accepts the request', () => {
  const sent = { workspaceId: 'ws', terminalId: null, terminalTitle: undefined, selection: undefined, submit: false, caret: 0 }
  const clean = helpers.plainJson(sent)
  assert.deepEqual(clean, { workspaceId: 'ws', terminalId: null, submit: false, caret: 0 })
  assert.equal('terminalTitle' in clean, false)
  assert.equal(helpers.plainJson(undefined), undefined)
})

// ---- follow the active tab ----------------------------------------------------------------

const { followDecision, isTyping } = helpers
const IDS = ['t1', 't2', 't3']

test('followDecision: a valid id other than the open tab switches', () => {
  assert.equal(followDecision('t2', IDS, 't1', false), 'switch')
  assert.equal(followDecision('t2', IDS, null, false), 'switch')
})

test('followDecision: an id that is not one of the terminals is ignored', () => {
  assert.equal(followDecision('gone', IDS, 't1', false), 'ignore')
  assert.equal(followDecision('t2', [], 't1', false), 'ignore')
  assert.equal(followDecision('t2', undefined, 't1', false), 'ignore')
})

test('followDecision: no id, or the tab already open, is ignored', () => {
  assert.equal(followDecision(undefined, IDS, 't1', false), 'ignore')
  assert.equal(followDecision(null, IDS, 't1', false), 'ignore')
  assert.equal(followDecision(7, IDS, 't1', false), 'ignore')
  assert.equal(followDecision('t1', IDS, 't1', false), 'ignore')
})

test('followDecision: typing defers; the deferred call applies the latest id', () => {
  assert.equal(followDecision('t2', IDS, 't1', true), 'defer')
  // t3 became active while deferred; once typing stops the latest id is what switches.
  assert.equal(followDecision('t3', IDS, 't1', false), 'switch')
  // The user moved to the active tab by hand meanwhile: nothing left to do.
  assert.equal(followDecision('t3', IDS, 't3', false), 'ignore')
})

test('isTyping: needs editor focus and a key within 2 s', () => {
  assert.equal(isTyping(true, 10_000, 11_999), true)
  assert.equal(isTyping(true, 10_000, 12_000), false)
  assert.equal(isTyping(false, 10_000, 10_100), false)
  assert.equal(isTyping(true, undefined, 10_100), false)
})

const { normalizeFont, copyText, DEFAULT_FAMILY, DEFAULT_SIZE } = helpers

test('normalizeFont: blank, wrong type and unsafe family give the default', () => {
  for (const bad of ['', '   ', null, undefined, 12, {}, 'a;b', 'x{y}', 'a'.repeat(201)]) {
    const r = normalizeFont(bad, 14)
    assert.equal(r.family, DEFAULT_FAMILY)
    assert.equal(r.customFamily, false)
  }
})

test('normalizeFont: a real family is kept, trimmed and collapsed', () => {
  const r = normalizeFont("  JetBrains   Mono , monospace ", 14)
  assert.equal(r.family, 'JetBrains Mono , monospace')
  assert.equal(r.customFamily, true)
  assert.equal(normalizeFont(DEFAULT_FAMILY, 12).customFamily, false)
})

test('normalizeFont: size is clamped to 10-32 and bad values give the default', () => {
  assert.equal(normalizeFont('', 5).size, 10)
  assert.equal(normalizeFont('', 99).size, 32)
  assert.equal(normalizeFont('', 14).size, 14)
  assert.equal(normalizeFont('', '18').size, 18)
  for (const bad of [null, undefined, 'big', '', NaN, Infinity, {}, true]) assert.equal(normalizeFont('', bad).size, DEFAULT_SIZE)
})

test('copyText: selection when there is one, else the whole note', () => {
  const note = 'Xin chào\n```go\nfmt.Println("hi")\n```\n'
  assert.equal(copyText(note, 0, 8, true), 'Xin chào')
  assert.equal(copyText(note, 3, 3, true), note)
  assert.equal(copyText(note, 0, 8, false), note) // Preview: the selection is not visible
  assert.equal(copyText('', 0, 0, true), '')
  assert.equal(copyText(undefined, 0, 4, true), '')
})
