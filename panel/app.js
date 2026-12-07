(function () {
  'use strict'
  var api = window.orca
  var Ed = window.QNEditor
  var Md = window.QNMarkdown
  var SAVE_MS = 500

  var $ = function (id) { return document.getElementById(id) }
  var editor = $('editor')
  var preview = $('preview')
  var statusEl = $('status')
  var scopeBtn = $('scope')
  var scopeName = $('scope-name')
  var scopesEl = $('scopes')
  var countEl = $('count')
  var targetBtn = $('target')
  var menuEl = $('menu')

  // The note on screen. `terminalId` null = the workspace note. `orphan` = a tab note whose tab is gone.
  var cur = { workspaceId: null, terminalId: null, terminalTitle: '', orphan: false, label: 'Global note', loaded: false, seq: 0 }
  var focused = { workspaceId: null, label: 'Global note' } // the workspace Orca has focused
  var scopes = null // last scope.list answer
  var scopesOpen = true
  var ui = { bindKey: null, deleteKey: null, error: '' } // inline orphan actions
  var dirty = false
  var timer = null
  var mode = 'edit'
  var statusTimer = null
  var refreshTimer = null
  var refreshSeq = 0

  function el(tag, cls, text) {
    var n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }

  function setStatus(text, ms) {
    statusEl.textContent = text
    clearTimeout(statusTimer)
    if (ms) statusTimer = setTimeout(function () { statusEl.textContent = '' }, ms)
  }

  function updateCount() {
    var n = editor.value.length
    countEl.textContent = n.toLocaleString() + (n === 1 ? ' char' : ' chars')
  }

  // The host refuses an `undefined` field as "Invalid input", so send plain JSON only.
  function request(name, input) {
    return api.plugin.request(name, Ed.plainJson(input), { timeoutMs: 20000 })
  }

  function errText(e) { return e && e.message ? e.message : 'error' }

  function shortDate(ms) {
    if (!ms) return ''
    var d = new Date(ms)
    var now = new Date()
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  }

  // ---- saving -------------------------------------------------------------------------------

  function save(scope, text, caret) {
    return request('notes.set', {
      workspaceId: scope.workspaceId,
      terminalId: scope.terminalId,
      terminalTitle: scope.terminalTitle || undefined,
      text: text,
      caret: caret
    }).then(
      function () { setStatus('Saved', 1500) },
      function (e) { setStatus('Save failed: ' + errText(e)) }
    )
  }

  function snapshot() {
    return { workspaceId: cur.workspaceId, terminalId: cur.terminalId, terminalTitle: cur.terminalTitle }
  }

  function flush() {
    clearTimeout(timer)
    timer = null
    if (!dirty || !cur.loaded) return Promise.resolve()
    dirty = false
    return save(snapshot(), editor.value, editor.selectionStart)
  }

  function schedule() {
    dirty = true
    setStatus('Editing')
    clearTimeout(timer)
    timer = setTimeout(flush, SAVE_MS)
  }

  // ---- preview / mode -----------------------------------------------------------------------

  function renderPreview() {
    preview.innerHTML = Md.render(editor.value)
  }

  function setMode(next, persist) {
    mode = next === 'preview' ? 'preview' : 'edit'
    var isEdit = mode === 'edit'
    editor.hidden = !isEdit
    preview.hidden = isEdit
    $('tab-edit').classList.toggle('on', isEdit)
    $('tab-preview').classList.toggle('on', !isEdit)
    $('tab-edit').setAttribute('aria-selected', String(isEdit))
    $('tab-preview').setAttribute('aria-selected', String(!isEdit))
    if (isEdit) editor.focus()
    else renderPreview()
    paintInsert()
    if (persist) request('prefs.set', { mode: mode }).catch(function () {})
  }

  function setScopesOpen(open, persist) {
    scopesOpen = open
    scopesEl.hidden = !open
    scopeBtn.setAttribute('aria-expanded', String(open))
    scopeBtn.classList.toggle('open', open)
    if (persist) request('prefs.set', { scopesOpen: open }).catch(function () {})
  }

  // ---- scope model --------------------------------------------------------------------------

  function curTab() {
    if (!scopes || !cur.terminalId) return null
    for (var i = 0; i < scopes.tabs.length; i++) if (scopes.tabs[i].terminalId === cur.terminalId) return scopes.tabs[i]
    return null
  }

  function curOrphan() {
    if (!scopes || !cur.terminalId) return null
    for (var i = 0; i < scopes.orphans.length; i++) if (scopes.orphans[i].terminalId === cur.terminalId) return scopes.orphans[i]
    return null
  }

  function paintScopeName() {
    // The header names the note's tab, so the target is plain before anything is typed or inserted.
    var label = cur.terminalId && !cur.orphan ? 'Tab · ' + (cur.terminalTitle || cur.label) : cur.label
    scopeName.textContent = ellipsize(label, 40)
    scopeName.title = label
    scopeBtn.title = cur.workspaceId ? label + ' (show or hide the notes list)' : 'No workspace focused'
  }

  function ellipsize(text, max) {
    return text.length > max ? text.slice(0, max - 1) + '…' : text
  }

  // `preloaded` is a notes.get-shaped answer the caller already fetched (tab.open returns one).
  function load(scope, preloaded) {
    var seq = ++cur.seq
    cur.workspaceId = scope.workspaceId
    cur.terminalId = scope.terminalId || null
    cur.terminalTitle = scope.terminalTitle || ''
    cur.orphan = !!scope.orphan
    cur.label = scope.label
    cur.loaded = false
    paintScopeName()
    renderScopes()
    renderTarget()
    var got = preloaded ? Promise.resolve(preloaded) : request('notes.get', { workspaceId: cur.workspaceId, terminalId: cur.terminalId })
    return got.then(function (r) {
      if (seq !== cur.seq) return // a newer switch won
      var note = r && r.note
      editor.value = note ? note.text : ''
      cur.loaded = true
      dirty = false
      if (note && typeof note.caret === 'number') editor.setSelectionRange(note.caret, note.caret)
      updateCount()
      if (mode === 'preview') renderPreview()
      setStatus('')
      scheduleRefresh() // the footer target depends on which note is open
    }, function (e) {
      if (seq === cur.seq) setStatus('Load failed: ' + errText(e))
    })
  }

  function selectScope(scope) {
    var same = scope.workspaceId === cur.workspaceId && (scope.terminalId || null) === cur.terminalId && !!scope.orphan === cur.orphan
    if (same) return
    ui.bindKey = ui.deleteKey = null
    ui.error = ''
    flush().then(function () { return load(scope) })
  }

  // Picking a live tab switches the note and the send-to terminal together: the tab becomes the
  // workspace's last used one, which is also what opens by default next time. A click also brings
  // that tab forward in Orca (the worker does it and answers with the note), so the terminal on
  // screen is the one the note is for. Only a click does this, never a refresh or a follow.
  function selectTab(t) {
    var wid = cur.workspaceId
    var scope = { workspaceId: wid, terminalId: t.terminalId, terminalTitle: t.title, label: t.title }
    var same = wid === cur.workspaceId && t.terminalId === cur.terminalId && !cur.orphan
    request('target.set', { workspaceId: wid, terminalId: t.terminalId, target: t.terminalId }).catch(function () {})
    ui.bindKey = ui.deleteKey = null
    ui.error = ''
    pendingFollow = false
    lastActive = t.terminalId // what Orca shows after the focus is this tab; do not follow it back
    if (same) { request('tab.open', scope).catch(function () {}); return }
    flush().then(function () {
      return request('tab.open', scope).then(function (r) { return load(scope, r) }, function () { return load(scope) })
    })
  }

  function workspaceScope() {
    return { workspaceId: focused.workspaceId, terminalId: null, label: focused.label }
  }

  function tabScope(t) {
    return { workspaceId: focused.workspaceId, terminalId: t.terminalId, terminalTitle: t.title, label: t.title }
  }

  // The scope to open on: the default tab's note, else the workspace note (no tabs, or Orca could not list them).
  function defaultScope(list) {
    var t = list && list.defaultTab ? tabById(list.defaultTab) : null
    return t ? tabScope(t) : workspaceScope()
  }

  var ctxSeq = 0
  function openDefault() {
    var seq = ++ctxSeq
    if (!focused.workspaceId) return load(workspaceScope())
    return request('scope.list', { workspaceId: focused.workspaceId }).then(function (r) {
      if (seq !== ctxSeq) return
      scopes = r
      return load(defaultScope(r))
    }, function (e) {
      if (seq !== ctxSeq) return
      setStatus('Scope list failed: ' + errText(e))
      return load(workspaceScope())
    })
  }

  // ---- follow the tab Orca reports as active -------------------------------------------------
  // Only when the host sends activeTerminalId; without it nothing here runs. A switch from here
  // never focuses the terminal: Orca is already showing it.

  var lastActive = null // the last activeTerminalId seen
  var pendingFollow = false // a change not applied yet (the user was typing)
  var ctxTerminals = [] // the terminals of the last context payload
  var lastKeyAt = 0
  var followTimer = null

  function followNow() {
    clearTimeout(followTimer)
    if (!pendingFollow) return
    var ids = ctxTerminals.map(function (t) { return t.id })
    var typing = Ed.isTyping(document.activeElement === editor, lastKeyAt, Date.now())
    var d = Ed.followDecision(lastActive, ids, cur.orphan ? null : cur.terminalId, typing)
    if (d === 'defer') {
      // Ask again after 2 s idle (the blur listener asks sooner), with the latest id.
      followTimer = setTimeout(followNow, Math.max(100, Ed.TYPING_MS - (Date.now() - lastKeyAt) + 20))
      return
    }
    pendingFollow = false
    if (d !== 'switch') return
    var t = ctxTerminals.filter(function (x) { return x.id === lastActive })[0]
    var title = (t && t.title) || lastActive
    selectScope({ workspaceId: focused.workspaceId, terminalId: lastActive, terminalTitle: title, label: title })
  }

  function onActive(ctx) {
    ctxTerminals = ctx && Array.isArray(ctx.terminals) ? ctx.terminals : []
    var id = ctx && typeof ctx.activeTerminalId === 'string' && ctx.activeTerminalId ? ctx.activeTerminalId : null
    if (!id) return // field absent: today's behaviour
    if (id !== lastActive) { lastActive = id; pendingFollow = true }
    followNow()
  }

  function onContext(ctx) {
    var id = ctx && ctx.workspaceId ? ctx.workspaceId : null
    var label = ctx ? (ctx.displayName || ctx.branch || 'Workspace') : 'Global note'
    focused.label = label
    var notice = ctx ? Ed.tabsNotice(ctx.tabsUnavailable) : ''
    var noticeChanged = notice !== focused.notice
    focused.notice = notice
    if (id === cur.workspaceId && cur.seq > 0) {
      if (noticeChanged) renderScopes()
      if (cur.terminalId === null && label !== cur.label) { cur.label = label; paintScopeName() }
      scheduleRefresh()
      onActive(ctx)
      return
    }
    focused.workspaceId = id
    lastActive = null
    pendingFollow = false
    // Save the note we are leaving under its own scope, then open the new workspace's note.
    var leaving = snapshot()
    var text = editor.value
    var caret = editor.selectionStart
    var wasDirty = dirty && cur.loaded
    clearTimeout(timer)
    dirty = false
    scopes = null
    ui.bindKey = ui.deleteKey = null
    var done = wasDirty ? save(leaving, text, caret) : Promise.resolve()
    done.then(function () { return openDefault() }).then(function () { onActive(ctx) })
  }

  // ---- scope list ---------------------------------------------------------------------------

  function scheduleRefresh() {
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(refresh, 150)
  }

  function refresh() {
    var seq = ++refreshSeq
    var wid = cur.workspaceId
    if (!wid) { scopes = null; renderScopes(); renderTarget(); return Promise.resolve() }
    return request('scope.list', { workspaceId: wid, terminalId: cur.orphan ? null : cur.terminalId }).then(function (r) {
      if (seq !== refreshSeq || wid !== cur.workspaceId) return
      scopes = r
      var tab = curTab()
      if (cur.terminalId && !cur.orphan) {
        if (tab) {
          if (cur.terminalTitle !== tab.title) { cur.terminalTitle = tab.title; paintScopeName() }
        } else if (r.terminalsKnown) {
          // The tab we were editing is gone: its note is now orphaned. Save, then open the default tab.
          flush().then(function () { return load(defaultScope(r)) })
          return
        }
      }
      renderScopes()
      renderTarget()
    }, function (e) {
      if (seq === refreshSeq) setStatus('Scope list failed: ' + errText(e))
    })
  }

  // The current note's dot follows what is typed, before the next refresh.
  function markCurrentDot() {
    if (!scopes) return
    var has = editor.value.trim().length > 0
    var changed = false
    if (!cur.terminalId) {
      if (scopes.workspace.hasNote !== has) { scopes.workspace.hasNote = has; changed = true }
    } else {
      var t = curTab()
      if (t && t.hasNote !== has) { t.hasNote = has; changed = true }
    }
    if (changed) renderScopes()
  }

  function badge(state) {
    var b = el('span', 'badge s-' + state, state)
    b.title = 'Agent is ' + state
    return b
  }

  function row(opts) {
    var b = el('button', 'row' + (opts.selected ? ' sel' : ''))
    b.type = 'button'
    if (opts.title) b.title = opts.title
    b.appendChild(el('span', 'dot' + (opts.hasNote ? ' on' : ''), ''))
    var name = el('span', 'name', opts.name)
    b.appendChild(name)
    if (opts.sub) b.appendChild(el('span', 'sub', opts.sub))
    if (opts.badge) b.appendChild(badge(opts.badge))
    b.addEventListener('click', opts.onClick)
    return b
  }

  function section(title, count) {
    var h = el('div', 'sec')
    h.appendChild(el('span', null, title))
    if (count != null) h.appendChild(el('span', 'n', String(count)))
    return h
  }

  function renderScopes() {
    scopesEl.textContent = ''
    var wid = cur.workspaceId
    if (!wid) {
      scopesEl.appendChild(row({ name: 'Global note', sub: 'no workspace focused', selected: true, hasNote: editor.value.trim().length > 0, onClick: function () {} }))
      return
    }
    var ws = scopes ? scopes.workspace : null
    function workspaceRow() {
      scopesEl.appendChild(section('Workspace note'))
      scopesEl.appendChild(row({
        name: focused.label,
        selected: !cur.terminalId,
        hasNote: ws ? ws.hasNote : false,
        title: 'One note for the whole workspace',
        onClick: function () { selectScope(workspaceScope()) }
      }))
    }
    if (!scopes) { workspaceRow(); return }

    var agents = scopes.tabs.filter(function (t) { return t.kind === 'agent' })
    var plain = scopes.tabs.filter(function (t) { return t.kind === 'plain' })
    function tabRow(t) {
      return row({
        name: t.title,
        sub: t.kind === 'agent' && t.agent ? t.agent : '',
        badge: t.state,
        selected: cur.terminalId === t.terminalId && !cur.orphan,
        hasNote: t.hasNote,
        title: 'Tab note · ' + t.title,
        onClick: function () { selectTab(t) }
      })
    }
    if (agents.length) {
      scopesEl.appendChild(section('Agents', agents.length))
      agents.forEach(function (t) { scopesEl.appendChild(tabRow(t)) })
    }
    if (plain.length) {
      scopesEl.appendChild(section('Tabs', plain.length))
      plain.forEach(function (t) { scopesEl.appendChild(tabRow(t)) })
    }
    if (focused.notice) scopesEl.appendChild(el('div', 'hint', focused.notice))
    else if (!scopes.terminalsKnown) scopesEl.appendChild(el('div', 'hint', 'Tabs unavailable right now'))
    if (scopes.orphans.length) {
      scopesEl.appendChild(section('Orphaned', scopes.orphans.length))
      var empties = scopes.orphans.filter(function (o) { return o.empty }).length
      if (empties) {
        var cleanRow = el('div', 'acts')
        cleanRow.appendChild(action('Clean up empty (' + empties + ')', cleanUpEmpty))
        scopesEl.appendChild(cleanRow)
      }
      scopes.orphans.forEach(function (o) { scopesEl.appendChild(orphanRow(o)) })
    }
    workspaceRow()
  }

  function orphanName(o) { return o.terminalTitle || o.title || 'Closed tab' }

  function orphanRow(o) {
    var wrap = el('div', 'orph' + (cur.orphan && cur.terminalId === o.terminalId ? ' sel' : ''))
    var head = row({
      name: orphanName(o),
      sub: shortDate(o.updatedAt),
      selected: false,
      hasNote: o.length > 0,
      title: (o.title ? o.title + ' · ' : '') + 'tab closed · last edited ' + new Date(o.updatedAt).toLocaleString(),
      onClick: function () { openOrphan(o) }
    })
    wrap.appendChild(head)
    if (o.title && o.title !== orphanName(o)) wrap.appendChild(el('div', 'snip', o.title))

    var acts = el('div', 'acts')
    acts.appendChild(action('Open', function () { openOrphan(o) }))
    acts.appendChild(action('Bind to tab', function () {
      ui.bindKey = ui.bindKey === o.key ? null : o.key
      ui.deleteKey = null
      ui.error = ''
      renderScopes()
    }))
    acts.appendChild(action('Delete', function () {
      ui.deleteKey = ui.deleteKey === o.key ? null : o.key
      ui.bindKey = null
      ui.error = ''
      renderScopes()
    }, 'danger'))
    wrap.appendChild(acts)

    if (ui.bindKey === o.key) {
      var pick = el('div', 'pick')
      pick.appendChild(el('span', 'lead', 'Move to:'))
      var tabs = scopes ? scopes.tabs : []
      if (!tabs.length) pick.appendChild(el('span', 'hint', 'no tabs'))
      tabs.forEach(function (t) {
        var c = action(t.title + (t.hasNote ? ' •' : ''), function () { bind(o, t) })
        c.title = t.hasNote ? 'This tab already has a note; binding is refused unless it is empty' : 'Move the note to this tab'
        pick.appendChild(c)
      })
      wrap.appendChild(pick)
    }
    if (ui.deleteKey === o.key) {
      var conf = el('div', 'pick')
      conf.appendChild(el('span', 'lead', 'Delete this note for good?'))
      conf.appendChild(action('Delete', function () { remove(o) }, 'danger'))
      conf.appendChild(action('Cancel', function () { ui.deleteKey = null; renderScopes() }))
      wrap.appendChild(conf)
    }
    if (ui.error && (ui.bindKey === o.key || ui.deleteKey === o.key)) wrap.appendChild(el('div', 'err', ui.error))
    return wrap
  }

  function action(text, fn, cls) {
    var b = el('button', 'act' + (cls ? ' ' + cls : ''), text)
    b.type = 'button'
    b.addEventListener('click', function (ev) { ev.stopPropagation(); fn() })
    return b
  }

  function openOrphan(o) {
    selectScope({ workspaceId: cur.workspaceId, terminalId: o.terminalId, terminalTitle: o.terminalTitle, orphan: true, label: 'Orphaned · ' + orphanName(o) })
  }

  function bind(o, tab) {
    var wid = cur.workspaceId
    var viewing = cur.orphan && cur.terminalId === o.terminalId
    var pre = viewing ? flush() : Promise.resolve()
    pre.then(function () {
      return request('notes.rebind', {
        from: { workspaceId: wid, terminalId: o.terminalId },
        to: { workspaceId: wid, terminalId: tab.terminalId },
        terminalTitle: tab.title
      })
    }).then(function () {
      ui.bindKey = null
      ui.error = ''
      setStatus('Moved to ' + tab.title, 2500)
      if (viewing) return load({ workspaceId: wid, terminalId: tab.terminalId, terminalTitle: tab.title, label: tab.title })
      return refresh()
    }).then(function () { return refresh() }, function (e) {
      ui.error = e && e.code === 'conflict' ? tab.title + ' already has a note. Open it, or pick an empty tab.' : 'Move failed: ' + errText(e)
      renderScopes()
    })
  }

  function cleanUpEmpty() {
    var viewing = cur.orphan && scopes && scopes.orphans.some(function (o) { return o.empty && o.terminalId === cur.terminalId })
    if (viewing) { clearTimeout(timer); dirty = false }
    request('notes.cleanEmpty', { workspaceId: cur.workspaceId }).then(function (r) {
      setStatus('Removed ' + r.deleted + ' empty note' + (r.deleted === 1 ? '' : 's'), 2500)
      if (viewing) return openDefault()
      return refresh()
    }, function (e) { setStatus('Clean up failed: ' + errText(e)) })
  }

  function remove(o) {
    var wid = cur.workspaceId
    var viewing = cur.orphan && cur.terminalId === o.terminalId
    if (viewing) { clearTimeout(timer); dirty = false }
    request('notes.delete', { workspaceId: wid, terminalId: o.terminalId }).then(function () {
      ui.deleteKey = null
      ui.error = ''
      setStatus('Deleted', 2000)
      if (viewing) return openDefault()
      return refresh()
    }, function (e) {
      ui.error = 'Delete failed: ' + errText(e)
      renderScopes()
    })
  }

  // ---- target (footer) ----------------------------------------------------------------------

  function tabById(id) {
    if (!scopes || !id) return null
    for (var i = 0; i < scopes.tabs.length; i++) if (scopes.tabs[i].terminalId === id) return scopes.tabs[i]
    return null
  }

  function renderTarget() {
    paintInsert()
    targetBtn.textContent = ''
    var t = scopes ? tabById(scopes.target) : null
    // Only the workspace note chooses its terminal; a tab note always goes to its own tab.
    var canPick = !!scopes && !cur.terminalId && scopes.tabs.length > 0
    targetBtn.disabled = !canPick
    if (!t) {
      targetBtn.appendChild(el('span', 'muted', canPick ? '→ pick a terminal' : '→ no terminal'))
      targetBtn.title = 'Terminal this note will send to'
      return
    }
    targetBtn.appendChild(el('span', null, '→ ' + t.title))
    if (t.state) {
      targetBtn.appendChild(el('span', 'muted', ' · '))
      targetBtn.appendChild(el('span', 'tstate s-' + t.state, t.state))
    }
    targetBtn.title = 'Sends to ' + t.title + (t.agent ? ' (' + t.agent + ')' : '') +
      (canPick ? '. Click to change.' : cur.terminalId && !cur.orphan ? '. A tab note always goes to its own tab.' : '.')
  }

  function closeMenu() { menuEl.hidden = true; menuEl.textContent = '' }

  function openMenu() {
    if (!scopes || !scopes.tabs.length || cur.terminalId) return
    menuEl.textContent = ''
    scopes.tabs.forEach(function (t) {
      var b = el('button', 'mi' + (t.terminalId === scopes.target ? ' sel' : ''))
      b.type = 'button'
      b.appendChild(el('span', 'name', t.title))
      if (t.state) b.appendChild(badge(t.state))
      else b.appendChild(el('span', 'sub', 'tab'))
      b.addEventListener('click', function () {
        closeMenu()
        request('target.set', { workspaceId: cur.workspaceId, terminalId: null, target: t.terminalId })
          .then(function () { return refresh() }, function (e) { setStatus('Target failed: ' + errText(e)) })
      })
      menuEl.appendChild(b)
    })
    menuEl.hidden = false
  }

  targetBtn.addEventListener('click', function (ev) {
    ev.stopPropagation()
    closeInsertMenu()
    if (menuEl.hidden) openMenu(); else closeMenu()
  })
  document.addEventListener('click', function (ev) {
    if (!menuEl.contains(ev.target)) closeMenu()
    if (!insertMenu.contains(ev.target) && ev.target !== insertMore) closeInsertMenu()
  })
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') { closeMenu(); closeInsertMenu(); hideConfirm() }
  })

  // ---- insert into the terminal -------------------------------------------------------------

  var insertBtn = $('insert')
  var insertMore = $('insert-more')
  var insertMenu = $('insert-menu')
  var toastEl = $('toast')
  var confirmEl = $('confirm')
  var toastTimer = null
  var insertBusy = false

  function closeInsertMenu() { insertMenu.hidden = true }
  function hideConfirm() { confirmEl.hidden = true }

  function toast(text, isErr) {
    toastEl.textContent = text
    toastEl.className = 'toast' + (isErr ? ' err' : '')
    toastEl.hidden = false
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () { toastEl.hidden = true }, isErr ? 7000 : 3500)
  }

  // The selected part of the note, only while the editor is the visible view.
  function selectionText() {
    if (mode !== 'edit' || editor.selectionEnd <= editor.selectionStart) return ''
    return editor.value.slice(editor.selectionStart, editor.selectionEnd)
  }

  function canInsert() { return !!cur.workspaceId && !cur.orphan && cur.loaded }

  function paintInsert() {
    if (copyBtn) paintCopy() // copyBtn is set further down; paint calls before that are skipped
    var ok = canInsert()
    insertBtn.disabled = !ok
    insertMore.disabled = !ok
    var what = selectionText() ? 'Insert selection' : 'Insert note'
    var tab = ok ? (cur.terminalId ? curTab() : tabById(scopes && scopes.target)) : null
    var name = tab ? tab.title : ok && cur.terminalId ? cur.terminalTitle : ''
    insertBtn.textContent = name ? 'Insert → ' + ellipsize(name, 14) : what
    insertBtn.title = ok
      ? (name ? what + ' into ' + name + ' without pressing Enter (Mod+Enter)' : 'Type into the terminal without pressing Enter (Mod+Enter)')
      : cur.orphan ? 'This note\'s tab is closed. Bind it to a tab first.' : 'No workspace focused'
  }

  function insertErrText(e) {
    switch (e && e.code) {
      case 'not_focused_workspace': return 'Orca only sends to terminals of the workspace you are looking at. Open that workspace first.'
      case 'no_target': return 'No terminal to send to. Pick one with the → button below.'
      case 'target_gone': return 'That terminal is closed. Pick another one, or bind this note to a tab.'
      case 'denied': return 'Orca refused the send: ' + errText(e)
      case 'empty': return 'Nothing to insert.'
      // A typed error can reach the panel as plain action_failed; its message is already worded for the user.
      case 'action_failed': return errText(e)
      default: return 'Insert failed: ' + errText(e)
    }
  }

  function showConfirm(t) {
    $('confirm-text').textContent = t.title + ' is working. Send now?'
    confirmEl.hidden = false
  }

  function doInsert(submit, confirmed) {
    closeInsertMenu()
    if (!canInsert()) {
      if (cur.orphan) toast('This note\'s tab is closed. Bind it to a tab first.', true)
      return
    }
    if (insertBusy) return
    var t = scopes ? tabById(scopes.target) : null
    // A working agent still takes a draft; only a send (Enter) asks first.
    if (submit && !confirmed && t && t.state === 'working') { showConfirm(t); return }
    hideConfirm()
    var sel = selectionText()
    var scope = { workspaceId: cur.workspaceId, terminalId: cur.terminalId }
    insertBusy = true
    flush().then(function () {
      return request('insert', { workspaceId: scope.workspaceId, scope: scope, selection: sel || undefined, submit: submit })
    }).then(function (r) {
      toast((submit ? 'Sent to ' : 'Inserted into ') + (r.terminalTitle || 'terminal') + (sel ? ' (selection)' : ''))
    }, function (e) {
      toast(insertErrText(e), true)
    }).then(function () { insertBusy = false })
  }

  insertBtn.addEventListener('click', function () { doInsert(false, false) })
  insertMore.addEventListener('click', function (ev) {
    ev.stopPropagation()
    closeMenu()
    insertMenu.hidden = !insertMenu.hidden
  })
  $('insert-send').addEventListener('click', function () { doInsert(true, false) })
  $('confirm-yes').addEventListener('click', function () { doInsert(true, true) })
  $('confirm-no').addEventListener('click', hideConfirm)
  // Mod+Enter inserts, Mod+Shift+Enter inserts and presses Enter, from anywhere in the panel.
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Enter' || ev.isComposing || ev.altKey || !(ev.metaKey || ev.ctrlKey)) return
    ev.preventDefault()
    doInsert(ev.shiftKey, false)
  })
  ;['select', 'keyup', 'mouseup', 'input', 'focus'].forEach(function (name) { editor.addEventListener(name, paintInsert) })

  // ---- copy to the clipboard ----------------------------------------------------------------
  // Works without a terminal. Orca has no clipboard API for plugins, so the panel frame's own
  // clipboard is used: the async API first, then a hidden textarea and execCommand('copy').

  var copyBtn = $('copy')
  var copyTimer = null

  function legacyCopy(text) {
    var ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none'
    var prev = document.activeElement
    var s = editor.selectionStart
    var e = editor.selectionEnd
    document.body.appendChild(ta)
    ta.select()
    var ok = false
    try { ok = document.execCommand('copy') } catch (err) { ok = false }
    document.body.removeChild(ta)
    if (prev && prev.focus) prev.focus()
    if (prev === editor) editor.setSelectionRange(s, e)
    return ok
  }

  // Resolves to '' when the text was copied, else the reason it was not.
  function writeClipboard(text) {
    var apiReason = 'the clipboard API is missing'
    var viaApi = navigator.clipboard && navigator.clipboard.writeText
      ? navigator.clipboard.writeText(text).then(function () { return '' }, function (e) { return (e && (e.name || e.message)) || 'the clipboard API refused' })
      : Promise.resolve(apiReason)
    return viaApi.then(function (reason) {
      if (!reason) return { ok: true, via: 'clipboard API' }
      if (legacyCopy(text)) return { ok: true, via: 'execCommand' }
      return { ok: false, reason: reason + '; execCommand copy was refused too' }
    })
  }

  function doCopy() {
    if (!cur.loaded) return
    var hadSelection = selectionText() !== ''
    var text = Ed.copyText(editor.value, editor.selectionStart, editor.selectionEnd, mode === 'edit')
    if (!text) { setStatus('Nothing to copy', 2000); return }
    writeClipboard(text).then(function (r) {
      if (!r.ok) { setStatus('Copy failed: ' + r.reason, 8000); return }
      copyBtn.textContent = 'Copied'
      copyBtn.title = (hadSelection ? 'Copied the selection' : 'Copied the note') + ' as Markdown'
      clearTimeout(copyTimer)
      copyTimer = setTimeout(function () { copyBtn.textContent = 'Copy'; paintCopy() }, 1500)
    })
  }

  function paintCopy() {
    copyBtn.disabled = !cur.loaded
    if (copyBtn.textContent === 'Copy') {
      copyBtn.title = (selectionText() ? 'Copy the selection' : 'Copy the whole note') + ' as Markdown (Mod+Shift+C)'
    }
  }

  copyBtn.addEventListener('click', doCopy)
  document.addEventListener('keydown', function (ev) {
    if (ev.key.toLowerCase() !== 'c' || !ev.shiftKey || ev.altKey || ev.isComposing || !(ev.metaKey || ev.ctrlKey)) return
    ev.preventDefault()
    doCopy()
  })

  // ---- font settings ------------------------------------------------------------------------
  // `editorFontFamily` / `editorFontSize` live in the plugin's settings (Orca Settings and this
  // popover write the same two values). A bad value falls back to the default, never breaks the panel.

  var fontBtn = $('font-btn')
  var fontPop = $('font-pop')
  var fontFamilyIn = $('font-family')
  var fontSizeIn = $('font-size')
  var fontNow = Ed.normalizeFont(null, null)
  var FONT_SUGGESTIONS = [Ed.DEFAULT_FAMILY, 'ui-monospace', 'Menlo', 'JetBrains Mono', 'system-ui']

  FONT_SUGGESTIONS.forEach(function (f) {
    var o = document.createElement('option')
    o.value = f
    $('font-list').appendChild(o)
  })

  function applyFont(rawFamily, rawSize) {
    var f = Ed.normalizeFont(rawFamily, rawSize)
    // A family the browser cannot parse is as bad as a blank one.
    try {
      if (f.customFamily && window.CSS && CSS.supports && !CSS.supports('font-family', f.family)) f = Ed.normalizeFont(null, rawSize)
    } catch (e) { f = Ed.normalizeFont(null, rawSize) }
    fontNow = f
    var st = document.documentElement.style
    if (f.customFamily) {
      st.setProperty('--qn-font', f.family)
      st.setProperty('--qn-preview-font', f.family)
    } else {
      st.removeProperty('--qn-font')
      st.removeProperty('--qn-preview-font')
    }
    st.setProperty('--qn-size', f.size + 'px')
    paintFontPop(rawFamily)
  }

  // Keep what the person is typing; repaint the field they are not in.
  function paintFontPop(rawFamily) {
    if (document.activeElement !== fontFamilyIn) fontFamilyIn.value = typeof rawFamily === 'string' && rawFamily.trim() ? rawFamily : ''
    if (document.activeElement !== fontSizeIn) fontSizeIn.value = String(fontNow.size)
  }

  function readFontSettings() {
    return api.settings.get().then(function (all) {
      var s = all && typeof all === 'object' ? all : {}
      applyFont(s.editorFontFamily, s.editorFontSize)
    }, function () { applyFont(null, null) })
  }

  function writeSetting(key, value) {
    return api.settings.set(key, value).catch(function (e) { setStatus('Font setting failed: ' + errText(e), 5000) })
  }

  function setFamily(text) {
    var v = text.trim()
    applyFont(v, fontNow.size)
    writeSetting('editorFontFamily', v)
  }

  function setSize(n) {
    var v = Ed.normalizeFont(null, n).size
    applyFont(fontFamilyIn.value, v)
    fontSizeIn.value = String(v)
    writeSetting('editorFontSize', v)
  }

  function togglePop(open) {
    fontPop.hidden = !open
    fontBtn.setAttribute('aria-expanded', String(open))
    if (open) { closeMenu(); closeInsertMenu(); fontFamilyIn.focus() }
  }

  fontBtn.addEventListener('click', function () { togglePop(fontPop.hidden) })
  fontFamilyIn.addEventListener('change', function () { setFamily(fontFamilyIn.value) })
  fontFamilyIn.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); setFamily(fontFamilyIn.value) } })
  fontSizeIn.addEventListener('change', function () { setSize(fontSizeIn.value) })
  fontSizeIn.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); setSize(fontSizeIn.value) } })
  $('font-dec').addEventListener('click', function () { setSize(fontNow.size - 1) })
  $('font-inc').addEventListener('click', function () { setSize(fontNow.size + 1) })
  $('font-reset').addEventListener('click', function () {
    applyFont(Ed.DEFAULT_FAMILY, Ed.DEFAULT_SIZE)
    fontFamilyIn.value = ''
    fontSizeIn.value = String(Ed.DEFAULT_SIZE)
    writeSetting('editorFontFamily', Ed.DEFAULT_FAMILY)
    writeSetting('editorFontSize', Ed.DEFAULT_SIZE)
  })
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !fontPop.hidden) { togglePop(false); fontBtn.focus() }
  })

  try {
    api.settings.onDidChange(function () { readFontSettings() })
  } catch (e) { /* settings:own missing: the defaults stay */ }
  readFontSettings()

  // "Quick Notes: Open" (Mod+Alt+J) asks the panel to focus the editor. The worker also keeps a
  // flag for a panel that mounts after the command ran.
  function claimFocus() {
    request('focus.pending').then(function (r) {
      if (r && r.pending) {
        setMode('edit', false)
        // Best effort: the panel is a webview guest and Orca has no plugin API to focus it, so
        // this only places the caret; the first click in the panel gives it keyboard focus.
        try { window.focus() } catch (e) { /* ignore */ }
        editor.focus()
      }
    }, function () {})
  }
  api.plugin.on('focus.editor', claimFocus)

  // ---- editing helpers ----------------------------------------------------------------------

  function apply(edit) {
    editor.focus()
    editor.setSelectionRange(edit.from, edit.to)
    var ok = false
    try { ok = document.execCommand('insertText', false, edit.insert) } catch (e) { ok = false }
    if (!ok) {
      editor.setRangeText(edit.insert, edit.from, edit.to, 'end')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    }
    editor.setSelectionRange(edit.selStart, edit.selEnd)
  }

  editor.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.metaKey || ev.ctrlKey || ev.altKey) return
    var edit = null
    if (ev.key === 'Enter' && !ev.shiftKey) edit = Ed.onEnter(editor.value, editor.selectionStart, editor.selectionEnd)
    else if (ev.key === 'Tab') edit = Ed.onTab(editor.value, editor.selectionStart, editor.selectionEnd, ev.shiftKey)
    if (ev.key === 'Tab') ev.preventDefault() // keep focus in the editor even when there is nothing to shift
    if (edit) {
      ev.preventDefault()
      apply(edit)
    }
  })

  editor.addEventListener('input', function () {
    updateCount()
    schedule()
    markCurrentDot()
  })
  editor.addEventListener('blur', function () { flush(); followNow() })
  editor.addEventListener('keydown', function () { lastKeyAt = Date.now() })
  window.addEventListener('pagehide', function () { flush() })
  document.addEventListener('visibilitychange', function () { if (document.hidden) flush() })

  $('tab-edit').addEventListener('click', function () { setMode('edit', true) })
  $('tab-preview').addEventListener('click', function () { flush(); setMode('preview', true) })
  scopeBtn.addEventListener('click', function () { setScopesOpen(!scopesOpen, true) })

  // ---- boot ---------------------------------------------------------------------------------

  request('prefs.get').then(function (p) {
    if (p && p.mode) setMode(p.mode, false)
    if (p) setScopesOpen(p.scopesOpen !== false, false)
  }, function () {})
  claimFocus()
  var first = true
  function boot(ctx) { if (first) first = false; onContext(ctx) }
  // Orca hides the id of a workspace without an identity from panels, so the panel never reads
  // the event's workspaceId: the event only says "something changed", the worker answers who.
  var readSeq = 0
  function readContext() {
    var seq = ++readSeq
    return request('context.get').then(function (r) {
      if (seq !== readSeq) return
      boot(r && r.workspaceKey ? { workspaceId: r.workspaceKey, displayName: r.label, tabsUnavailable: r.tabsUnavailable, terminals: r.terminals, activeTerminalId: r.activeTerminalId } : null)
    }, function () {
      if (seq === readSeq && first) boot(null)
    })
  }
  api.on('workspace.changed', function () { readContext() })
  api.on('agent.status.changed', function () { scheduleRefresh() })
  // In case the first event is slow or this Orca does not replay the current context.
  readContext()
  updateCount()
})()
