// Small Markdown to HTML renderer (MIT, written for this plugin, no dependencies, no network).
// Safe by construction: all text is HTML-escaped before any markup is added, and only http(s)/mailto
// links are emitted. Supports headings, paragraphs, bold/italic/strike, inline and fenced code,
// block quotes, ordered/unordered/task lists (nested by indent), links, rules and pipe tables.
(function (root) {
  'use strict'

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  }

  function safeUrl(u) {
    var url = u.replace(/&amp;/g, '&')
    return /^(https?:\/\/|mailto:)/i.test(url) ? esc(url) : null
  }

  function inline(raw) {
    var codes = []
    var s = esc(raw).replace(/`([^`]+)`/g, function (_, c) {
      codes.push('<code>' + c + '</code>')
      return '\u0000' + (codes.length - 1) + '\u0000'
    })
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (all, label, url) {
      var u = safeUrl(url)
      return u ? '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + label + '</a>' : all
    })
    s = s
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/__([^_]+)__/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    return s.replace(/\u0000(\d+)\u0000/g, function (_, i) {
      return codes[+i]
    })
  }

  var ITEM_RE = /^(\s*)([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?(.*)$/

  function renderList(lines, i) {
    // Renders consecutive list lines starting at i; nested lists by deeper indent.
    var base = ITEM_RE.exec(lines[i])[1].replace(/\t/g, '  ').length
    var ordered = /\d/.test(ITEM_RE.exec(lines[i])[2])
    var html = ordered ? '<ol>' : '<ul>'
    while (i < lines.length) {
      var m = ITEM_RE.exec(lines[i])
      if (!m) break
      var indent = m[1].replace(/\t/g, '  ').length
      if (indent < base) break
      if (indent === base && /\d/.test(m[2]) !== ordered) break // bullet and numbered lists are separate lists
      if (indent > base) {
        var nested = renderList(lines, i)
        html = html.replace(/<\/li>$/, nested.html + '</li>')
        i = nested.next
        continue
      }
      var task = m[3]
      var body = inline(m[4])
      if (task) {
        var done = /[xX]/.test(task)
        body = '<input type="checkbox" disabled' + (done ? ' checked' : '') + '> <span class="t">' + body + '</span>'
        html += '<li class="task' + (done ? ' done' : '') + '">' + body + '</li>'
      } else html += '<li>' + body + '</li>'
      i++
    }
    return { html: html + (ordered ? '</ol>' : '</ul>'), next: i }
  }

  function splitRow(line) {
    return line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(function (c) {
      return c.trim()
    })
  }

  function render(md) {
    var lines = String(md).replace(/\r\n?/g, '\n').split('\n')
    var out = []
    var i = 0
    while (i < lines.length) {
      var line = lines[i]
      var fence = /^\s*(```|~~~)\s*([\w-]*)/.exec(line)
      if (fence) {
        var buf = []
        i++
        while (i < lines.length && !new RegExp('^\\s*' + fence[1]).test(lines[i])) buf.push(lines[i++])
        i++
        out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>')
        continue
      }
      if (/^\s*$/.test(line)) {
        i++
        continue
      }
      var h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
      if (h) {
        out.push('<h' + h[1].length + '>' + inline(h[2]) + '</h' + h[1].length + '>')
        i++
        continue
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        out.push('<hr>')
        i++
        continue
      }
      if (/^\s*>/.test(line)) {
        var q = []
        while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''))
        out.push('<blockquote>' + render(q.join('\n')) + '</blockquote>')
        continue
      }
      if (ITEM_RE.test(line)) {
        var l = renderList(lines, i)
        out.push(l.html)
        i = l.next
        continue
      }
      if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        var head = splitRow(line)
        i += 2
        var rows = []
        while (i < lines.length && /\|/.test(lines[i]) && !/^\s*$/.test(lines[i])) rows.push(splitRow(lines[i++]))
        out.push(
          '<table><thead><tr>' + head.map(function (c) { return '<th>' + inline(c) + '</th>' }).join('') +
            '</tr></thead><tbody>' +
            rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + inline(c) + '</td>' }).join('') + '</tr>' }).join('') +
            '</tbody></table>'
        )
        continue
      }
      var para = []
      while (
        i < lines.length &&
        !/^\s*$/.test(lines[i]) &&
        !/^(#{1,6}\s|\s*(```|~~~)|\s*>)/.test(lines[i]) &&
        !ITEM_RE.test(lines[i])
      )
        para.push(lines[i++])
      out.push('<p>' + inline(para.join('\n')).replace(/\n/g, '<br>') + '</p>')
    }
    return out.join('\n')
  }

  var api = { render: render }
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.QNMarkdown = api
})(typeof window !== 'undefined' ? window : globalThis)
