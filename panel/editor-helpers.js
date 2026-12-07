// Pure Markdown editing helpers for a <textarea>. Each returns an edit
// { from, to, insert, selStart, selEnd } (replace text[from,to] with insert, then select), or null
// when the browser default should run. Loaded as a classic script in the panel and as CommonJS in tests.
(function (root) {
  'use strict'

  var LIST_RE = /^(\s*)([-*+]|\d+\.)(\s+\[[ xX]\])?(\s+)/

  function lineStart(text, pos) {
    return text.lastIndexOf('\n', pos - 1) + 1
  }
  function lineEnd(text, pos) {
    var i = text.indexOf('\n', pos)
    return i < 0 ? text.length : i
  }

  function nextMarker(marker) {
    var m = /^(\d+)\.$/.exec(marker)
    return m ? String(parseInt(m[1], 10) + 1) + '.' : marker
  }

  // Enter inside a list item: continue the list, or end it when the item is empty.
  function onEnter(text, start, end) {
    if (start !== end) return null
    var ls = lineStart(text, start)
    var line = text.slice(ls, lineEnd(text, start))
    var m = LIST_RE.exec(line)
    if (!m) return null
    var prefixLen = m[0].length
    if (start - ls < prefixLen) return null // caret inside the marker: plain newline
    var content = line.slice(prefixLen)
    if (content.trim() === '') {
      // Empty item: remove the marker and leave a blank line, which ends the list.
      return { from: ls, to: ls + line.length, insert: '', selStart: ls, selEnd: ls }
    }
    var box = m[3] ? ' [ ]' : ''
    var prefix = m[1] + nextMarker(m[2]) + box + m[4]
    var insert = '\n' + prefix
    var caret = start + insert.length
    return { from: start, to: start, insert: insert, selStart: caret, selEnd: caret }
  }

  var UNIT = '  '

  // Tab / Shift+Tab. With a selection (or on a list line) it shifts whole lines; otherwise Tab
  // inserts two spaces and Shift+Tab does nothing.
  function onTab(text, start, end, shift) {
    var collapsed = start === end
    if (collapsed) {
      var ls0 = lineStart(text, start)
      var isList = LIST_RE.test(text.slice(ls0, lineEnd(text, start)))
      if (!isList) {
        if (shift) return null
        return { from: start, to: end, insert: UNIT, selStart: start + UNIT.length, selEnd: start + UNIT.length }
      }
    }
    var from = lineStart(text, start)
    // A selection ending at the very start of a line does not include that line.
    var last = !collapsed && end > start && text.charAt(end - 1) === '\n' ? end - 1 : end
    var to = lineEnd(text, last)
    var lines = text.slice(from, to).split('\n')
    var firstDelta = 0
    var total = 0
    var out = lines.map(function (line, i) {
      var next = line
      if (!shift) next = UNIT + line
      else if (line.indexOf(UNIT) === 0) next = line.slice(UNIT.length)
      else if (line.charAt(0) === ' ') next = line.slice(1)
      else if (line.charAt(0) === '\t') next = line.slice(1)
      var d = next.length - line.length
      if (i === 0) firstDelta = d
      total += d
      return next
    })
    var insert = out.join('\n')
    if (insert === text.slice(from, to)) return null
    // A selection that begins at a line start keeps covering that line's new indent.
    var selStart = collapsed ? start + firstDelta : start === from ? from : Math.max(from, start + firstDelta)
    var selEnd = collapsed ? selStart : end + total
    return { from: from, to: to, insert: insert, selStart: selStart, selEnd: selEnd }
  }

  function applyEdit(text, edit) {
    return text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
  }

  // The host validates plugin.request input as plain JSON: a field set to `undefined` is refused
  // as "Invalid input". The round trip drops those keys and keeps null, numbers and strings.
  function plainJson(input) {
    return input === undefined ? undefined : JSON.parse(JSON.stringify(input))
  }

  // The line shown where the tab list would be, for a workspace whose tabs this Orca cannot read.
  function tabsNotice(tabsUnavailable) {
    return tabsUnavailable === 'remote-host'
      ? 'Tabs of workspaces on a paired Orca server are not visible to plugins yet. The workspace note works.'
      : ''
  }

  // The user counts as typing while the editor has focus and a key went down in the last 2 s.
  var TYPING_MS = 2000
  function isTyping(editorFocused, lastKeyAt, now) {
    return !!editorFocused && typeof lastKeyAt === 'number' && now - lastKeyAt < TYPING_MS
  }

  // Whether the open note should follow the tab Orca reports as active. Returns 'switch', 'defer'
  // (the user is typing: ask again on blur or after 2 s idle, with the latest id) or 'ignore'
  // (no id, an id that is not one of the payload's terminals, or the tab is already open).
  function followDecision(activeId, terminalIds, currentId, typing) {
    if (typeof activeId !== 'string' || !activeId) return 'ignore'
    if (!Array.isArray(terminalIds) || terminalIds.indexOf(activeId) < 0) return 'ignore'
    if (activeId === currentId) return 'ignore'
    return typing ? 'defer' : 'switch'
  }

  // ---- font settings ---------------------------------------------------------------------------

  var DEFAULT_FAMILY = "ui-monospace, 'SF Mono', Menlo, monospace"
  var DEFAULT_SIZE = 12
  var MIN_SIZE = 10
  var MAX_SIZE = 32

  // Turns whatever the settings store holds into values the panel can apply. A wrong type, a blank
  // string, a family with CSS-breaking characters or a size that is not a finite number gives the
  // default; a size outside 10-32 is clamped. `customFamily` is false for the default, so Preview
  // keeps its own text font until the person picks one.
  function normalizeFont(rawFamily, rawSize) {
    var family = DEFAULT_FAMILY
    if (typeof rawFamily === 'string') {
      var f = rawFamily.replace(/\s+/g, ' ').trim()
      if (f && f.length <= 200 && !/[;{}<>\\]/.test(f)) family = f
    }
    var size = DEFAULT_SIZE
    var n = typeof rawSize === 'string' && rawSize.trim() !== '' ? Number(rawSize) : rawSize
    if (typeof n === 'number' && isFinite(n)) size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(n * 2) / 2))
    return { family: family, size: size, customFamily: family !== DEFAULT_FAMILY }
  }

  // ---- copy -----------------------------------------------------------------------------------

  // What Copy puts on the clipboard: the selection when there is one, else the whole note, raw
  // Markdown. `selectionVisible` is false when the editor is not the visible view (Preview).
  function copyText(value, selStart, selEnd, selectionVisible) {
    var text = typeof value === 'string' ? value : ''
    if (selectionVisible && typeof selStart === 'number' && typeof selEnd === 'number' && selEnd > selStart) {
      return text.slice(selStart, selEnd)
    }
    return text
  }

  var api = {
    DEFAULT_FAMILY: DEFAULT_FAMILY,
    DEFAULT_SIZE: DEFAULT_SIZE,
    MIN_SIZE: MIN_SIZE,
    MAX_SIZE: MAX_SIZE,
    normalizeFont: normalizeFont,
    copyText: copyText,
    onEnter: onEnter,
    onTab: onTab,
    applyEdit: applyEdit,
    plainJson: plainJson,
    tabsNotice: tabsNotice,
    isTyping: isTyping,
    followDecision: followDecision,
    TYPING_MS: TYPING_MS
  }
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.QNEditor = api
})(typeof window !== 'undefined' ? window : globalThis)
