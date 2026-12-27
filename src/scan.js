'use strict'
const fs = require('fs')
const path = require('path')
const { rules, APP_GUIDE } = require('./rules')
const { satisfies } = require('./semver')

const CORE_PKGS = new Set(['@capacitor/core', '@capacitor/cli', '@capacitor/android', '@capacitor/ios'])

// Which rule group a file of the package belongs to (path relative to the package root, with /).
function kindOf (rel) {
  const base = rel.split('/').pop()
  if (base === 'Package.swift') return 'spm'
  if (base === 'gradle.properties') return 'gradle-properties'
  if (/\.gradle(\.kts)?$/.test(base)) return 'gradle'
  if (/\.(java|kt)$/.test(base) && /(^|\/)android\//.test(rel)) return 'android-src'
  if (/\.(swift|m|mm|h)$/.test(base) && /(^|\/)ios\//.test(rel)) return 'ios-src'
  return null
}

// Replace comments with spaces (newlines kept, so line numbers stay right). Knows about
// "..." and '...' strings so that URLs like "https://jitpack.io" survive. With blankStrings
// (used for Java/Kotlin/Swift sources) the string contents are blanked too.
function stripComments (src, { blankStrings = false } = {}) {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    const d = src[i + 1]
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') { out += ' '; i++ }
    } else if (c === '/' && d === '*') {
      out += '  '; i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++ }
      if (i < n) { out += '  '; i += 2 }
    } else if (c === '"' || c === "'") {
      const q = c
      out += c; i++
      while (i < n && src[i] !== q && src[i] !== '\n') {
        if (src[i] === '\\' && i + 1 < n) { out += blankStrings ? '  ' : src[i] + src[i + 1]; i += 2; continue }
        out += blankStrings ? ' ' : src[i]; i++
      }
      if (i < n) { out += src[i]; i++ }
    } else {
      out += c; i++
    }
  }
  return out
}

function lineOf (text, index) {
  let line = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

function scanText (rel, text) {
  const kind = kindOf(rel)
  if (!kind) return []
  const clean = kind === 'gradle-properties' ? text.replace(/^\s*#.*$/gm, '')
    : stripComments(text, { blankStrings: kind === 'android-src' || kind === 'ios-src' })
  const found = []
  for (const r of rules) {
    if (!r.files.includes(kind)) continue
    const re = new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g')
    let m
    while ((m = re.exec(clean)) !== null) {
      found.push({ rule: r.id, severity: r.severity, file: rel, line: lineOf(clean, m.index), match: m[0].trim().slice(0, 80), message: r.message, fix: r.fix, guide: r.guide })
      if (m[0].length === 0) re.lastIndex++
    }
  }
  return found
}

// One finding per rule and file: the first line, plus how many times it appears.
function dedupe (found) {
  const byKey = new Map()
  for (const f of found) {
    const k = f.rule + '\0' + f.file
    const prev = byKey.get(k)
    if (prev) prev.count++
    else byKey.set(k, Object.assign({}, f, { count: 1 }))
  }
  return [...byKey.values()]
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'build', 'Pods', '.gradle', 'test', 'tests', 'androidTest', '__tests__', 'example', 'example-app', 'demo'])

function walk (dir, root, acc) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return acc }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue
      walk(full, root, acc)
    } else if (e.isFile()) {
      const rel = path.relative(root, full).split(path.sep).join('/')
      if (kindOf(rel)) acc.push(rel)
    }
  }
  return acc
}

function peerVerdict (pkg, target) {
  const range = (pkg.peerDependencies || {})['@capacitor/core']
  if (!range) return { range: null, peer: 'none' }
  let ok
  try { ok = satisfies(target, range) } catch { ok = null }
  return { range, peer: ok === null ? 'unknown' : ok ? 'admits' : 'excludes' }
}

function scanFiles (dir, files) {
  const findings = []
  for (const rel of files) {
    let text
    try { text = fs.readFileSync(path.join(dir, rel), 'utf8') } catch { continue }
    findings.push(...dedupe(scanText(rel, text)))
  }
  return findings
}

// Only the app's build files, not plugin source, generated modules or Pods.
function scanApp (root) {
  const findings = scanFiles(root, [
    'android/build.gradle', 'android/build.gradle.kts',
    'android/app/build.gradle', 'android/app/build.gradle.kts',
    'android/gradle.properties', 'ios/App/CapApp-SPM/Package.swift'
  ])
  for (const f of findings) f.guide = APP_GUIDE
  const errors = findings.filter(f => f.severity === 'error').length
  return { errors, warnings: findings.length - errors, findings }
}

// Scan one installed plugin directory.
function scanPackage (dir, { target = '9.0.0' } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const files = walk(dir, dir, [])
  const findings = scanFiles(dir, files)
  const hasAndroid = files.some(f => kindOf(f) === 'android-src')
  const hasIos = files.some(f => kindOf(f) === 'ios-src')
  const libGradle = files.find(f => /^android\/build\.gradle(\.kts)?$/.test(f))
  if (hasAndroid && libGradle) {
    const g = stripComments(fs.readFileSync(path.join(dir, libGradle), 'utf8'))
    if (!/consumerProguardFiles/.test(g)) {
      findings.push({ rule: 'r8-no-consumer-rules', severity: 'warning', file: libGradle, line: 1, count: 1, match: '', message: 'No consumerProguardFiles: Capacitor 9 apps run R8 in release by default, and classes the plugin reaches by reflection can be stripped', fix: 'Ship android/proguard-rules.pro via consumerProguardFiles and test with minifyEnabled true', guide: 'https://capacitorjs.com/docs/updating/plugins/9-0' })
    }
  }
  const pv = peerVerdict(pkg, target)
  const errors = findings.filter(f => f.severity === 'error').length
  const warnings = findings.length - errors
  // capacitor-swift-pm only breaks apps that install iOS plugins with Swift Package
  // Manager; CocoaPods apps still build. Keep it apart from errors that hit everyone.
  const spmErrors = findings.filter(f => f.severity === 'error' && SPM_ONLY.has(f.rule)).length
  let verdict
  if (errors > spmErrors) verdict = 'breaks'
  else if (pv.peer === 'excludes') verdict = 'peer-only'
  else if (spmErrors) verdict = 'breaks-spm'
  else if (warnings) verdict = 'warnings'
  else verdict = 'ok'
  return { name: pkg.name, version: pkg.version, peerRange: pv.range, peer: pv.peer, android: hasAndroid, ios: hasIos, verdict, errors, warnings, findings }
}

const SPM_ONLY = new Set(['spm-capacitor-swift-pm'])

function isPlugin (pkg, dir) {
  if (!pkg || !pkg.name || CORE_PKGS.has(pkg.name)) return false
  if (pkg.capacitor && (pkg.capacitor.android || pkg.capacitor.ios)) return true
  const deps = Object.assign({}, pkg.dependencies, pkg.peerDependencies)
  if (!deps['@capacitor/core']) return false
  return fs.existsSync(path.join(dir, 'android')) || fs.existsSync(path.join(dir, 'ios'))
}

// Find installed Capacitor plugins under <root>/node_modules (npm, yarn and pnpm layouts).
function findPlugins (root) {
  const out = new Map()
  const seen = new Set()
  function visitModules (nm) {
    let entries
    try { entries = fs.readdirSync(nm, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue
      if (e.name === '.bin') continue
      const full = path.join(nm, e.name)
      if (e.name === '.pnpm') {
        for (const store of safeList(full)) visitModules(path.join(full, store, 'node_modules'))
        continue
      }
      if (e.name.startsWith('@')) {
        for (const s of safeList(full)) visitPkg(path.join(full, s))
      } else visitPkg(full)
    }
  }
  function visitPkg (dir) {
    let real
    try { real = fs.realpathSync(dir) } catch { return }
    if (seen.has(real)) return
    seen.add(real)
    let pkg
    try { pkg = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8')) } catch { return }
    if (isPlugin(pkg, real)) {
      const key = pkg.name + '@' + pkg.version
      if (!out.has(key)) out.set(key, { dir: real, rel: path.relative(root, dir).split(path.sep).join('/') })
    }
    visitModules(path.join(dir, 'node_modules'))
  }
  visitModules(path.join(root, 'node_modules'))
  return [...out.values()]
}

function safeList (d) {
  try { return fs.readdirSync(d) } catch { return [] }
}

function scanProject (root, opts = {}) {
  return findPlugins(root).map(p => Object.assign(scanPackage(p.dir, opts), { path: p.rel }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// An ignore entry is a package name, or name@range (the range is matched against the installed version).
function parseIgnoreEntry (entry) {
  const text = String(entry).trim()
  const at = text.lastIndexOf('@')
  if (at <= 0) return { name: text, range: null }
  return { name: text.slice(0, at), range: text.slice(at + 1) }
}

function isIgnored (result, entries) {
  return entries.some(entry => {
    const { name, range } = parseIgnoreEntry(entry)
    if (!name || result.name !== name) return false
    if (!range) return true
    try { return satisfies(result.version, range) } catch { return false }
  })
}

function readIgnoreFile (root) {
  let parsed
  try { parsed = JSON.parse(fs.readFileSync(path.join(root, '.capacitor9-check.json'), 'utf8')) } catch { return [] }
  return Array.isArray(parsed && parsed.ignore) ? parsed.ignore.filter(x => typeof x === 'string') : []
}

module.exports = { parseIgnoreEntry, isIgnored, readIgnoreFile, dedupe, kindOf, stripComments, scanText, scanApp, scanPackage, findPlugins, scanProject, peerVerdict }
