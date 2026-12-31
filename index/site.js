#!/usr/bin/env node
'use strict'
// Builds the static site from data/index.json and data/events.json:
//   site/index.html  - table of the 300 most downloaded Capacitor plugins, filters, search, #<name> anchors
//   site/feed.xml    - RSS of verdict changes between weekly runs
//   site/index.json, site/events.json - the raw data
// Usage: node index/site.js [dataDir] [outDir]
const fs = require('fs')
const path = require('path')
const { direction, ORDER } = require('./events')

const REPO = 'https://github.com/jesusborobia3/capacitor9-check'
const SITE = 'https://jesusborobia3.github.io/capacitor9-check/'
const PLUGIN_GUIDE = 'https://capacitorjs.com/docs/updating/plugins/9-0'
const APP_GUIDE = 'https://capacitorjs.com/docs/updating/9-0'

const LABEL = { breaks: 'Breaks', 'breaks-spm': 'Breaks with SPM', 'peer-only': 'Peer range only', warnings: 'Warnings', ok: 'Clean' }
const HELP = {
  breaks: 'uses an Android/iOS API or build setting that Capacitor 9 removed: the native build will very likely fail',
  'breaks-spm': 'the only error is capacitor-swift-pm in Package.swift: iOS apps that use Swift Package Manager fail, CocoaPods apps still build',
  'peer-only': 'no removed API found, but peerDependencies @capacitor/core excludes 9.0.0, so npm install fails with ERESOLVE',
  warnings: 'may break depending on the app (Cordova layer, R8 without consumer rules, project.hasProperty...)',
  ok: 'nothing from the official 9.0 guides found in its native code or build files'
}
const PEER = { admits: 'admits 9', excludes: 'excludes 9', none: 'no peer', unknown: '?' }

function esc (s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

// Anchor id for a package name: "@capacitor-community/sqlite" -> "capacitor-community/sqlite" (keeps the slash so it cannot collide with an unscoped name). The CLI links to the same id.
function anchor (name) {
  return String(name).replace(/^@/, '').replace(/[^A-Za-z0-9._/-]+/g, '-')
}

function fmt (n) {
  n = Number(n) || 0
  return n >= 1e6 ? (n / 1e6).toFixed(1) + ' M' : n >= 1e3 ? Math.round(n / 1e3) + ' k' : String(n)
}

// "Installs silently": npm puts it on Capacitor 9 without ERESOLVE, but the native build breaks.
function silent (p) {
  return (p.verdict === 'breaks' || p.verdict === 'breaks-spm') && p.peer !== 'excludes'
}

function findingsCell (p) {
  if (!p.findings || !p.findings.length) return '<span class="muted">none</span>'
  return p.findings.map((f) => `<span class="${f.severity === 'error' ? 'e' : 'w'}">${f.severity === 'error' ? '✗' : '!'} <code>${esc(f.file)}:${esc(f.line)}</code>${f.count > 1 ? ` <small>(+${f.count - 1})</small>` : ''} ${esc(f.message)}</span>${f.fix ? `<details class="fix"><summary>Fix</summary>${esc(f.fix)}</details>` : '<br>'}`).join('')
}

function row (p) {
  const id = anchor(p.name)
  const npm = `https://www.npmjs.com/package/${p.name}`
  const official = p.name.startsWith('@capacitor/')
  const flags = []
  if (silent(p)) flags.push('<span class="flag" title="the peer range lets npm install it on Capacitor 9 without a warning">installs without warning</span>')
  if (p.next) flags.push(`<span class="nx" title="prerelease newer than latest; not scanned">next: ${esc(p.next)}</span>`)
  const plat = [p.android ? 'Android' : '', p.ios ? 'iOS' : ''].filter(Boolean).join(' + ')
  return `<tr id="${esc(id)}" data-v="${esc(p.verdict)}" data-o="${official ? 'official' : 'community'}" data-s="${silent(p) ? 1 : 0}" data-name="${esc(p.name.toLowerCase())}">
<td><a href="#${esc(id)}">#</a> <a href="${esc(npm)}">${esc(p.name)}</a><br><small>${esc(p.version)} · ${esc(plat)}</small></td>
<td class="n">${esc(fmt(p.weekly))}</td>
<td><span class="st ${esc(p.verdict)}" title="${esc(HELP[p.verdict] || '')}">${esc(LABEL[p.verdict] || p.verdict)}</span>${flags.length ? '<br>' + flags.join(' ') : ''}</td>
<td><code>${esc(p.peerRange || '—')}</code><br><small>${esc(PEER[p.peer] || p.peer || '')}</small></td>
<td>${findingsCell(p)}</td>
</tr>`
}

function count (plugins, f) {
  return plugins.filter(f).length
}

function html (idx, events) {
  const plugins = [...(idx.plugins || [])].sort((a, b) => (b.weekly || 0) - (a.weekly || 0) || a.name.localeCompare(b.name))
  const s = (idx.summary && idx.summary.byVerdict) || {}
  const by = (v) => s[v] || { count: count(plugins, (p) => p.verdict === v), weekly: 0 }
  const silentN = count(plugins, (p) => p.verdict === 'breaks' && p.peer !== 'excludes')
  const official = plugins.filter((p) => p.name.startsWith('@capacitor/'))
  const officialErr = count(official, (p) => p.verdict !== 'ok' && p.verdict !== 'warnings')
  const officialWarn = count(official, (p) => p.verdict === 'warnings')
  const vbtn = ['all', ...ORDER].map((v) => `<button data-f="${v}">${v === 'all' ? 'All' : esc(LABEL[v])} (${v === 'all' ? plugins.length : count(plugins, (p) => p.verdict === v)})</button>`).join(' ')
  const recent = (events || []).slice(0, 10).map((e) => `<li>${esc(e.date.slice(0, 10))} <a href="#${esc(anchor(e.name))}">${esc(e.name)}</a>: ${esc(e.from ? LABEL[e.from] || e.from : 'new in top 300')} → ${esc(LABEL[e.to] || e.to)}</li>`).join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Capacitor 9 plugin check: which plugins still use what Capacitor 9 removed</title>
<meta name="description" content="The ${plugins.length} most downloaded Capacitor plugins on npm, scanned for the Android/iOS APIs and build settings that Capacitor 9 removed, and for peer ranges that exclude 9.">
<link rel="alternate" type="application/rss+xml" title="Capacitor 9 plugin verdict changes" href="feed.xml">
<style>
body{font:15px/1.45 system-ui,sans-serif;max-width:1200px;margin:2em auto;padding:0 1em;color:#222}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:.4em;vertical-align:top;text-align:left}td.n{text-align:right;white-space:nowrap}td:last-child{overflow-wrap:anywhere}
.st{padding:.1em .4em;border-radius:3px;white-space:nowrap}.ok{background:#d9f2d9}.warnings{background:#eef3c8}.peer-only{background:#fff1c2}.breaks-spm{background:#fbd9b5}.breaks{background:#f7c6c6}
.flag{color:#b00;font-size:85%}.nx{color:#06c;font-size:85%}.muted{color:#777}.e{color:#900}.w{color:#7a5a00}
button{margin:.1em;cursor:pointer}button.on{font-weight:bold}tr:target{outline:2px solid #36c}input,select{padding:.3em}code{font-size:90%}
/* phones: one card per row instead of a table wider than the screen */
.fix{margin:0 0 .4em 1.2em;font-size:90%}.fix summary{cursor:pointer;padding:.15em 0;width:max-content}
@media (max-width:700px){thead{display:none}table,tbody,tr,td{display:block}tr[hidden]{display:none}tr{border-bottom:1px solid #8886;padding:.6em 0}td,td.n,td.num{border:0;padding:.1em 0;text-align:left;overflow-wrap:anywhere}td:empty{display:none}td:nth-child(5):not(:empty)::before{content:"Findings: ";font-size:85%;opacity:.7}td:nth-child(2):not(:empty)::before{content:"Weekly downloads: ";font-size:85%;opacity:.7}td:nth-child(4):not(:empty)::before{content:"Peer @capacitor/core: ";font-size:85%;opacity:.7}}
</style></head><body>
<h1>Capacitor 9 plugin check</h1>
<p>Capacitor 9 removed a long list of Android and iOS plugin APIs, moved to AGP 9 and Gradle 9 and renamed the Swift package
(<a href="${PLUGIN_GUIDE}">plugin guide</a>, <a href="${APP_GUIDE}">app guide</a>). Many plugins declare
<code>@capacitor/core &gt;=8.0.0</code>, so npm installs them on 9 without a word and the native build fails later.
This page scans the native code and build files inside the latest npm release of the ${plugins.length} most downloaded
Capacitor plugins. Updated every Wednesday; last run ${esc((idx.generated || '').slice(0, 10))}.</p>
<p><b>${by('breaks').count}</b> plugins (${esc(fmt(by('breaks').weekly))} downloads a week) use something Capacitor 9 removed,
and <b>${silentN}</b> of them install on 9 without a warning.
<b>${by('breaks-spm').count}</b> more (${esc(fmt(by('breaks-spm').weekly))}) break only iOS apps that use Swift Package Manager:
their <code>Package.swift</code> still depends on <code>capacitor-swift-pm</code>, while CocoaPods apps still build.
Official <code>@capacitor/*</code> plugins: ${officialErr} of ${official.length} with errors, ${officialWarn} with warnings.</p>
<p><small>It is a static text search: "Breaks" means the build will very likely fail, not that it was seen failing, and "Clean" only
covers what the guides list. Check your own app: <code>npx github:jesusborobia3/capacitor9-check</code> or the
<a href="${REPO}#github-action">GitHub Action</a>. Wrong row? <a href="${REPO}/issues">Open an issue</a>.
· <a href="feed.xml">RSS of changes</a> · <a href="index.json">JSON</a></small></p>
${recent ? `<h2>Recent changes</h2><ul>${recent}</ul>` : ''}
<p>${vbtn} <select id="own" aria-label="Publisher"><option value="all">official + community</option><option value="official">official @capacitor/*</option><option value="community">community</option></select>
<label><input id="sil" type="checkbox"> only "installs without warning"</label>
<input id="q" type="search" placeholder="Filter by name" aria-label="Filter by name"></p>
<table><thead><tr><th>Plugin</th><th>Weekly</th><th>Verdict</th><th>Peer @capacitor/core</th><th>Findings (hover for the fix)</th></tr></thead>
<tbody>
${plugins.map(row).join('\n')}
</tbody></table>
<script>
(function(){var f='all',q=document.getElementById('q'),own=document.getElementById('own'),sil=document.getElementById('sil'),rows=[].slice.call(document.querySelectorAll('tbody tr')),bs=[].slice.call(document.querySelectorAll('button[data-f]'));
function apply(){var t=q.value.trim().toLowerCase(),o=own.value;rows.forEach(function(r){r.hidden=!((f==='all'||r.dataset.v===f)&&(o==='all'||r.dataset.o===o)&&(!sil.checked||r.dataset.s==='1')&&(!t||r.dataset.name.indexOf(t)>=0));});bs.forEach(function(b){b.className=b.dataset.f===f?'on':'';});}
bs.forEach(function(b){b.onclick=function(){f=b.dataset.f;apply();};});q.oninput=apply;own.onchange=apply;sil.onchange=apply;apply();})();
</script>
<script data-goatcounter="https://jesusbs14.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>
</body></html>
`
}

function rss (events, idx) {
  const items = (events || []).slice(0, 50).map((e) => {
    const what = e.kind === 'added'
      ? `entered the top 300 (${LABEL[e.to] || e.to})`
      : `${LABEL[e.from] || e.from} → ${LABEL[e.to] || e.to}${e.kind === 'release' ? ` (${e.prevVersion} → ${e.version})` : ' (rules changed)'}`
    return `<item><title>${esc(`${e.name}: ${what}`)}</title><link>${esc(`${SITE}#${anchor(e.name)}`)}</link><guid isPermaLink="false">${esc(`${e.name}@${e.version}:${e.to}:${e.date}`)}</guid><pubDate>${new Date(e.date).toUTCString()}</pubDate><category>${esc(direction(e.from, e.to))}</category></item>`
  }).join('\n')
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
<title>Capacitor 9 plugin check: verdict changes</title>
<link>${SITE}</link>
<description>One of the most downloaded Capacitor plugins changed verdict for Capacitor 9 (new release or rule change). Last run ${esc((idx.generated || '').slice(0, 10))}.</description>
${items}
</channel></rss>
`
}

function build (dataDir, outDir) {
  const idx = JSON.parse(fs.readFileSync(path.join(dataDir, 'index.json'), 'utf8'))
  let events = []
  try { events = JSON.parse(fs.readFileSync(path.join(dataDir, 'events.json'), 'utf8')) } catch { /* none yet */ }
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'index.html'), html(idx, events))
  fs.writeFileSync(path.join(outDir, 'feed.xml'), rss(events, idx))
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(idx))
  fs.writeFileSync(path.join(outDir, 'events.json'), JSON.stringify(events))
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '')
  return { plugins: (idx.plugins || []).length, events: events.length }
}

if (require.main === module) {
  const root = path.join(__dirname, '..')
  const [dataDir = path.join(root, 'data'), outDir = path.join(root, 'site')] = process.argv.slice(2)
  console.log(build(dataDir, outDir))
}

module.exports = { build, html, rss, anchor, esc, silent, LABEL, SITE }
