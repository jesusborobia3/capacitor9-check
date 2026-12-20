'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { changes, direction, append } = require('../index/events')
const { html, rss, anchor, silent, build } = require('../index/site')
const cli = require('../bin/capacitor9-check')

const row = (name, verdict, extra = {}) => ({ name, version: '1.0.0', weekly: 1000, peerRange: '>=8.0.0', peer: 'admits', android: true, ios: true, verdict, errors: 0, warnings: 0, findings: [], ...extra })
const idx = (plugins, generated = '2026-12-12T00:00:00Z') => ({ generated, target: '9.0.0', plugins })

test('changes: nothing on the first run', () => {
  assert.deepStrictEqual(changes(null, idx([row('a', 'breaks')])), [])
  assert.deepStrictEqual(changes(idx([]), idx([row('a', 'breaks')])), [])
})

test('changes: release, rules and added (clean newcomers are skipped)', () => {
  const old = idx([row('a', 'breaks'), row('b', 'ok'), row('c', 'ok')])
  const now = idx([row('a', 'ok', { version: '2.0.0' }), row('b', 'breaks-spm'), row('c', 'ok'), row('d', 'breaks'), row('e', 'ok')], '2026-12-16T05:41:00Z')
  const ev = changes(old, now)
  assert.deepStrictEqual(ev.map((e) => [e.name, e.kind, e.from, e.to]), [
    ['a', 'release', 'breaks', 'ok'], ['b', 'rules', 'ok', 'breaks-spm'], ['d', 'added', null, 'breaks']
  ])
  assert.strictEqual(ev[0].prevVersion, '1.0.0')
  assert.strictEqual(ev[0].date, '2026-12-16T05:41:00Z')
})

test('direction: breaks < breaks-spm < peer-only < warnings < ok', () => {
  assert.strictEqual(direction('breaks', 'breaks-spm'), 'better')
  assert.strictEqual(direction('ok', 'warnings'), 'worse')
  assert.strictEqual(direction(null, 'breaks'), 'added')
})

test('append keeps newest first and caps the list', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'c9-')), 'events.json')
  append(f, [{ n: 1 }])
  assert.deepStrictEqual(append(f, [{ n: 2 }, { n: 3 }], 2), [{ n: 2 }, { n: 3 }])
})

test('anchor is the same in the site and the CLI', () => {
  for (const n of ['@capacitor-community/sqlite', '@capgo/capacitor-updater', 'cordova-plugin-x', '@revenuecat/purchases-capacitor']) {
    assert.strictEqual(anchor(n), cli.anchor(n))
  }
  assert.strictEqual(anchor('@capacitor-community/sqlite'), 'capacitor-community/sqlite')
  assert.notStrictEqual(anchor('@capacitor/barcode-scanner'), anchor('capacitor-barcode-scanner'))
})

test('CLI text output links non-clean plugins to the index', () => {
  const out = cli.renderText([
    { name: '@acme/old', version: '8.1.0', path: 'node_modules/@acme/old', verdict: 'breaks', peer: 'admits', peerRange: '>=8.0.0', errors: 1, warnings: 0, findings: [] },
    { name: 'fine', version: '9.0.0', path: 'node_modules/fine', verdict: 'ok', peer: 'admits', peerRange: '>=9.0.0', errors: 0, warnings: 0, findings: [] }
  ], { dir: '.', target: '9.0.0' })
  assert.match(out, /index: https:\/\/jesusborobia3\.github\.io\/capacitor9-check\/#acme\/old/)
  assert.ok(!out.includes('#fine'))
  assert.match(out, /Index of the 300 most downloaded plugins/)
})

test('silent: breaks and the peer does not stop npm', () => {
  assert.strictEqual(silent(row('a', 'breaks')), true)
  assert.strictEqual(silent(row('a', 'breaks', { peer: 'none' })), true)
  assert.strictEqual(silent(row('a', 'breaks', { peer: 'excludes' })), false)
  assert.strictEqual(silent(row('a', 'peer-only', { peer: 'excludes' })), false)
  assert.strictEqual(silent(row('a', 'ok')), false)
})

test('html: rows sorted by downloads, counts, escaping and anchors', () => {
  const page = html(idx([
    row('@capacitor/app', 'ok', { weekly: 5e6, peerRange: '>=9.0.0' }),
    row('@x/old', 'breaks', { weekly: 2000, findings: [{ rule: 'gradle-proguard-android', severity: 'error', file: 'android/build.gradle', line: 33, count: 2, message: 'AGP 9 removed <proguard-android.txt>', fix: "getDefaultProguardFile('proguard-android-optimize.txt')" }] }),
    row('pinned', 'breaks', { peer: 'excludes', peerRange: '^7.0.0' }),
    row('spm', 'breaks-spm')
  ]), [])
  assert.match(page, /<tr id="x\/old" data-v="breaks" data-o="community" data-s="1"/)
  assert.match(page, /<tr id="pinned" data-v="breaks" data-o="community" data-s="0"/)
  assert.match(page, /<tr id="capacitor\/app" data-v="ok" data-o="official"/)
  assert.ok(page.indexOf('id="capacitor/app"') < page.indexOf('id="x/old"'))
  assert.match(page, /<b>2<\/b> plugins .* use something Capacitor 9 removed,\nand <b>1<\/b> of them install on 9 without a warning/)
  assert.match(page, /Official <code>@capacitor\/\*<\/code> plugins: 0 of 1 with errors, 0 with warnings/)
  assert.match(page, /AGP 9 removed &lt;proguard-android\.txt&gt;/)
  assert.match(page, /\(\+1\)/)
  assert.ok(!page.includes('<proguard-android.txt>'))
  assert.match(page, /Breaks with SPM \(1\)/)
})

test('rss: one item per event with anchor link', () => {
  const x = rss([{ date: '2026-12-16T05:41:00Z', name: '@capacitor-community/sqlite', from: 'breaks-spm', to: 'ok', version: '9.0.0', prevVersion: '8.1.1', kind: 'release' }], idx([]))
  assert.match(x, /<title>@capacitor-community\/sqlite: Breaks with SPM → Clean \(8\.1\.1 → 9\.0\.0\)<\/title>/)
  assert.match(x, /capacitor9-check\/#capacitor-community\/sqlite<\/link>/)
  assert.match(x, /<category>better<\/category>/)
})

test('build writes the site from the real data', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'c9s-'))
  const r = build(path.join(__dirname, '..', 'data'), out)
  assert.ok(r.plugins >= 100)
  for (const f of ['index.html', 'feed.xml', 'index.json', 'events.json', '.nojekyll']) assert.ok(fs.existsSync(path.join(out, f)), f)
  const page = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
  assert.ok(!/\/home\/|\/tmp\//.test(page), 'no local paths in the page')
  assert.ok(page.includes('<details class="fix"><summary>Fix</summary>') && !page.includes('title="Fix:'), 'fixes do not need a mouse')
  const ids = [...page.matchAll(/<tr id="([^"]+)"/g)].map((m) => m[1])
  assert.strictEqual(ids.length, r.plugins)
  assert.strictEqual(new Set(ids).size, ids.length, 'anchors are unique')
})
