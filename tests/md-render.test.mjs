import test from 'node:test'
import assert from 'node:assert/strict'
import md from '../panel/md-render.js'

const { render } = md

test('renders headings, emphasis, code and lists', () => {
  assert.equal(render('# Title'), '<h1>Title</h1>')
  assert.match(render('a **b** *c* `d`'), /<strong>b<\/strong> <em>c<\/em> <code>d<\/code>/)
  assert.equal(render('- a\n- b'), '<ul><li>a</li><li>b</li></ul>')
  assert.equal(render('1. a\n2. b'), '<ol><li>a</li><li>b</li></ol>')
  assert.match(render('- [x] done\n- [ ] todo'), /<input type="checkbox" disabled checked>.*<input type="checkbox" disabled>/s)
})

test('nests lists by indent', () => {
  assert.equal(render('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')
})

test('a numbered list right after a bullet list is its own list', () => {
  assert.equal(render('- a\n1. b'), '<ul><li>a</li></ul>\n<ol><li>b</li></ol>')
})

test('a checked task strikes only its own text, not nested items', () => {
  const html = render('- [x] done\n  - child')
  assert.match(html, /<span class="t">done<\/span><ul><li>child<\/li><\/ul><\/li>/)
})

test('escapes HTML and refuses script links', () => {
  const html = render('<script>alert(1)</script> [x](javascript:alert(1)) [ok](https://a.dev/x?a=1&b=2)')
  assert.ok(!html.includes('<script>'))
  assert.ok(!html.includes('href="javascript'))
  assert.match(html, /href="https:\/\/a\.dev\/x\?a=1&amp;b=2"/)
})

test('fenced code is literal', () => {
  assert.equal(render('```\n<b>*x*</b>\n```'), '<pre><code>&lt;b&gt;*x*&lt;/b&gt;</code></pre>')
})
