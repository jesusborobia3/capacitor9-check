#!/usr/bin/env node
'use strict'
const path = require('path')
const fs = require('fs')
const { rules } = require('../src/rules')
const { scanProject, scanApp, isIgnored, readIgnoreFile } = require('../src/scan')

const HELP = `Usage: capacitor9-check [dir] [--app] [--target 9.0.0] [--format text|json|github|markdown|sarif] [--fail-on error|warning|none] [--ignore <pkg[@range]>]...

Scans the Capacitor plugins installed in <dir>/node_modules (run npm ci first) for the
Android/iOS APIs and build settings that Capacitor 9 removed, and for peer ranges that
exclude Capacitor 9. Static text search: it does not compile anything.

--app also checks the app's Android and iOS build files, not its source code.
--ignore skips a plugin you already patched, by name or name@range (repeatable, or comma separated).
The same list can live in "ignore" in <dir>/.capacitor9-check.json.`

function parseArgs (argv) {
  const o = { dir: '.', target: '9.0.0', format: 'text', failOn: 'none', ignore: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-h' || a === '--help') o.help = true
    else if (a === '--app') o.app = true
    else if (a === '--target') o.target = argv[++i]
    else if (a === '--format') o.format = argv[++i]
    else if (a === '--fail-on') o.failOn = argv[++i]
    else if (a === '--ignore') { if (argv[i + 1] === undefined) throw new Error('--ignore needs a value'); o.ignore.push(...argv[++i].split(',').map(x => x.trim()).filter(Boolean)) }
    else if (a.startsWith('--')) throw new Error('Unknown option ' + a)
    else o.dir = a
  }
  if (!['text', 'json', 'github', 'markdown', 'sarif'].includes(o.format)) throw new Error('Bad --format ' + o.format)
  if (!['error', 'warning', 'none'].includes(o.failOn)) throw new Error('Bad --fail-on ' + o.failOn)
  return o
}

const INDEX = 'https://jesusborobia3.github.io/capacitor9-check/'
// Same id as the index page: "@capacitor-community/sqlite" -> "capacitor-community/sqlite" (keeps the slash so it cannot collide with an unscoped name).
function anchor (name) { return String(name).replace(/^@/, '').replace(/[^A-Za-z0-9._/-]+/g, '-') }

const LABEL = { breaks: 'BREAKS', 'breaks-spm': 'SPM', 'peer-only': 'PEER', warnings: 'WARN', ok: 'OK' }

function peerText (r) {
  if (r.peer === 'none') return 'no @capacitor/core peer'
  return `peer ${r.peerRange} ${r.peer === 'excludes' ? 'excludes' : r.peer === 'admits' ? 'admits' : '?'} target`
}

function textFinding (file, f) {
  return `       ${f.severity === 'error' ? 'x' : '!'} ${file}:${f.line}${f.count > 1 ? ` (+${f.count - 1} more)` : ''}  ${f.message}. Fix: ${f.fix}`
}

function renderText (results, o, app) {
  const lines = []
  if (app) {
    lines.push(`APP    ${app.errors} errors, ${app.warnings} warnings`)
    for (const f of app.findings) lines.push(textFinding(f.file, f))
  }
  if (!results.length) {
    lines.push(`No Capacitor plugins found in ${path.resolve(o.dir)}/node_modules. Did you run npm ci?`)
    return lines.join('\n') + '\n'
  }
  for (const r of results) {
    lines.push(`${LABEL[r.verdict].padEnd(6)} ${r.name}@${r.version}  (${peerText(r)}; ${r.errors} errors, ${r.warnings} warnings)`)
    for (const f of r.findings) lines.push(textFinding(`${r.path}/${f.file}`, f))
    if (r.verdict !== 'ok') lines.push(`       index: ${INDEX}#${anchor(r.name)}`)
  }
  const c = count(results)
  lines.push('', `${results.length} plugins: ${c.breaks} use removed APIs or settings, ${c['breaks-spm']} break only iOS apps that use Swift Package Manager, ${c['peer-only']} only blocked by the peer range, ${c.warnings} with warnings, ${c.ok} clean. Target ${o.target}.`)
  lines.push('Guide: https://capacitorjs.com/docs/updating/plugins/9-0')
  lines.push(`Index of the 300 most downloaded plugins: ${INDEX}`)
  return lines.join('\n') + '\n'
}

function esc (s) { return String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A') }

function renderGithub (results, o, app) {
  const lines = []
  function annotate (name, file, f) {
    lines.push(`::${f.severity} file=${file},line=${f.line},title=${esc(name + ': ' + f.rule)}::${esc(f.message + '. Fix: ' + f.fix)}`)
  }
  if (app) for (const f of app.findings) annotate('APP', f.file, f)
  for (const r of results) {
    for (const f of r.findings) annotate(r.name, `${r.path}/${f.file}`, f)
    if (r.peer === 'excludes') lines.push(`::warning title=${esc(r.name)}::${esc(`${r.name}@${r.version} declares @capacitor/core ${r.peerRange}, which excludes ${o.target}; npm install will fail with ERESOLVE`)}`)
  }
  return lines.join('\n') + (lines.length ? '\n' : '') + renderText(results, o, app)
}

function mdCell (s) { return String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ') }

function renderMarkdown (results, o, app) {
  const lines = [`## Capacitor ${o.target} plugin check`, '', '| Plugin | Version | Peer | Verdict | Errors | Warnings |', '|---|---|---|---|---|---|']
  for (const r of results) lines.push(`| ${mdCell(r.name)} | ${mdCell(r.version)} | ${mdCell(r.peerRange || '—')} | ${LABEL[r.verdict]} | ${r.errors} | ${r.warnings} |`)
  if (app) {
    lines.push('', '### APP', '', `${app.errors} errors, ${app.warnings} warnings`, '')
    for (const f of app.findings) lines.push(`- \`${mdCell(f.file)}:${f.line}\`: ${mdCell(f.message)}. Fix: ${mdCell(f.fix)}`)
  }
  const withF = results.filter(r => r.findings.length)
  if (withF.length) {
    lines.push('', '### Findings', '')
    for (const r of withF) for (const f of r.findings) lines.push(`- \`${mdCell(r.name)}\` \`${mdCell(f.file)}:${f.line}\`: ${mdCell(f.message)}. Fix: ${mdCell(f.fix)}`)
  }
  return lines.join('\n') + '\n'
}

function renderSarif (results, o, app) {
  const descriptors = []
  const ruleIndices = new Map()
  function addRule (id, message, severity) {
    if (!ruleIndices.has(id)) {
      ruleIndices.set(id, descriptors.length)
      descriptors.push({ id, shortDescription: { text: message }, defaultConfiguration: { level: severity } })
    }
    return ruleIndices.get(id)
  }
  for (const r of rules) addRule(r.id, r.message, r.severity)
  const findings = []
  function addFinding (file, f) {
    // Scan-generated findings (such as missing consumer rules) have no regex rule.
    const ruleIndex = addRule(f.rule, f.message, f.severity)
    findings.push({
      ruleId: f.rule,
      ruleIndex,
      level: f.severity,
      message: { text: f.message + '. Fix: ' + f.fix },
      locations: [{
        physicalLocation: {
          artifactLocation: { uri: file.split('/').map(encodeURIComponent).join('/') },
          region: { startLine: f.line }
        }
      }]
    })
  }
  if (app) for (const f of app.findings) addFinding(f.file, f)
  for (const r of results) for (const f of r.findings) addFinding(r.path + '/' + f.file, f)
  return JSON.stringify({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'capacitor9-check', informationUri: 'https://github.com/jesusborobia3/capacitor9-check', rules: descriptors } },
      results: findings
    }]
  }, null, 2) + '\n'
}

function count (results) {
  const c = { breaks: 0, 'breaks-spm': 0, 'peer-only': 0, warnings: 0, ok: 0 }
  for (const r of results) c[r.verdict]++
  return c
}

function exitCode (results, failOn, app) {
  if (failOn === 'none') return 0
  if (app && (app.errors || (failOn === 'warning' && app.warnings))) return 1
  const bad = results.some(r => r.verdict === 'breaks' || r.verdict === 'breaks-spm' || r.verdict === 'peer-only' || (failOn === 'warning' && r.verdict === 'warnings'))
  return bad ? 1 : 0
}

function main (argv) {
  let o
  try { o = parseArgs(argv) } catch (e) { process.stderr.write(e.message + '\n\n' + HELP + '\n'); return 2 }
  if (o.help) { process.stdout.write(HELP + '\n'); return 0 }
  const root = path.resolve(o.dir)
  if (fs.existsSync(path.join(root, '.pnp.cjs'))) {
    process.stderr.write('Yarn Plug\'n\'Play (.pnp.cjs) is not supported. Set nodeLinker: node-modules in .yarnrc.yml, then run yarn install before scanning.\n')
    return 2
  }
  const ignoreList = o.ignore.concat(readIgnoreFile(root))
  const results = scanProject(root, { target: o.target }).filter(r => !isIgnored(r, ignoreList))
  const app = o.app ? scanApp(root) : undefined
  const out = o.format === 'json' ? JSON.stringify({ target: o.target, plugins: results, app }, null, 2) + '\n'
    : o.format === 'github' ? renderGithub(results, o, app)
      : o.format === 'markdown' ? renderMarkdown(results, o, app)
        : o.format === 'sarif' ? renderSarif(results, o, app)
          : renderText(results, o, app)
  process.stdout.write(out)
  return exitCode(results, o.failOn, app)
}

if (require.main === module) process.exitCode = main(process.argv.slice(2))

module.exports = { anchor, INDEX, parseArgs, renderText, renderMarkdown, renderGithub, renderSarif, exitCode, main }
