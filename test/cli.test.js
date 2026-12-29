'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { execFileSync, spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const { fixture, write } = require('./fixture')
const { parseArgs, exitCode } = require('../bin/capacitor9-check')

const BIN = path.join(__dirname, '..', 'bin', 'capacitor9-check.js')

test('parseArgs', () => {
  assert.deepStrictEqual(parseArgs(['app', '--format', 'json', '--fail-on', 'error']), { dir: 'app', target: '9.0.0', format: 'json', failOn: 'error', ignore: [] })
  assert.deepStrictEqual(parseArgs(['--ignore', 'a, b@^1', '--ignore', 'c']).ignore, ['a', 'b@^1', 'c'])
  assert.deepStrictEqual(parseArgs(['--ignore', '']).ignore, [])
  assert.throws(() => parseArgs(['--ignore']))
  assert.throws(() => parseArgs(['--format', 'xml']))
  assert.throws(() => parseArgs(['--nope']))
})

test('exitCode', () => {
  const r = [{ verdict: 'warnings' }]
  assert.strictEqual(exitCode(r, 'none'), 0)
  assert.strictEqual(exitCode(r, 'error'), 0)
  assert.strictEqual(exitCode(r, 'warning'), 1)
  assert.strictEqual(exitCode([{ verdict: 'peer-only' }], 'error'), 1)
  assert.strictEqual(exitCode([{ verdict: 'breaks-spm' }], 'error'), 1)
  assert.strictEqual(exitCode([{ verdict: 'breaks-spm' }], 'none'), 0)
})

test('text output and --fail-on', () => {
  const root = fixture()
  const out = execFileSync('node', [BIN, root], { encoding: 'utf8' })
  assert.match(out, /SPM    @acme\/old@8\.1\.0/)
  assert.match(out, /PEER {3}peer-only@1\.0\.0/)
  assert.match(out, /4 plugins: 1 use removed APIs or settings, 1 break only iOS apps that use Swift Package Manager/)
  const fail = spawnSync('node', [BIN, root, '--fail-on', 'error'], { encoding: 'utf8' })
  assert.strictEqual(fail.status, 1)
})

test('github annotations point at node_modules files', () => {
  const root = fixture()
  const out = execFileSync('node', [BIN, root, '--format', 'github'], { encoding: 'utf8' })
  assert.match(out, /^::error file=node_modules\/@acme\/old\/Package\.swift,line=1,title=@acme\/old: spm-capacitor-swift-pm::/m)
  assert.match(out, /^::warning title=peer-only::peer-only@1\.0\.0 declares @capacitor\/core \^8\.0\.0, which excludes 9\.0\.0/m)
})

test('json and markdown', () => {
  const root = fixture()
  const j = JSON.parse(execFileSync('node', [BIN, root, '--format', 'json'], { encoding: 'utf8' }))
  assert.strictEqual(j.target, '9.0.0')
  assert.strictEqual(j.plugins.length, 4)
  const md = execFileSync('node', [BIN, root, '--format', 'markdown'], { encoding: 'utf8' })
  assert.match(md, /\| @acme\/old \| 8\.1\.0 \| >=8\.0\.0 \| SPM \|/)
})

test('SARIF 2.1.0 maps every file finding to its rule and relative location', () => {
  const root = fixture()
  write(root, 'android/build.gradle', 'jcenter()')
  write(root, 'node_modules/new-plugin/android/src/main/java/With space #.java', '@NativePlugin class Old {}')
  const run = (...args) => spawnSync('node', [BIN, root, '--app', ...args], { encoding: 'utf8' })
  const json = JSON.parse(run('--format', 'json').stdout)
  const output = run('--format', 'sarif', '--fail-on', 'error')
  assert.strictEqual(output.status, 1)
  const sarif = JSON.parse(output.stdout)
  assert.strictEqual(sarif.version, '2.1.0')
  assert.strictEqual(sarif.runs.length, 1)
  const { tool, results } = sarif.runs[0]
  const { rules } = require('../src/rules')
  assert.deepStrictEqual(tool.driver.rules.slice(0, rules.length).map(r => [r.id, r.shortDescription.text]), rules.map(r => [r.id, r.message]))
  const expected = [
    ...json.app.findings.map(f => [f, f.file]),
    ...json.plugins.flatMap(p => p.findings.map(f => [f, p.path + '/' + f.file]))
  ]
  assert.deepStrictEqual(results.map(r => {
    const { artifactLocation, region } = r.locations[0].physicalLocation
    assert.strictEqual(tool.driver.rules[r.ruleIndex].id, r.ruleId)
    assert.match(r.message.text, /Fix:/)
    return [r.ruleId, r.level, decodeURIComponent(artifactLocation.uri), region.startLine]
  }), expected.map(([f, file]) => [f.rule, f.severity, file, f.line]))
  assert.ok(results.some(r => r.ruleId === 'r8-no-consumer-rules'))
  assert.ok(results.some(r => r.locations[0].physicalLocation.artifactLocation.uri.includes('With%20space%20%23.java')))
  const ignored = run('--format', 'sarif', '--ignore', '@acme/old')
  const remaining = JSON.parse(ignored.stdout).runs[0].results.map(r => decodeURIComponent(r.locations[0].physicalLocation.artifactLocation.uri))
  assert.ok(!remaining.includes('node_modules/@acme/old/Package.swift'))
  assert.ok(remaining.some(file => file.includes('/old/node_modules/nested-plugin/')))
  assert.match(run('--help').stdout, /sarif/)
})

test('SARIF empty projects still have valid empty results', () => {
  const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'c9c-sarif-'))
  try {
    const out = execFileSync('node', [BIN, root, '--format', 'sarif'], { encoding: 'utf8' })
    assert.deepStrictEqual(JSON.parse(out).runs[0].results, [])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('empty project says so', () => {
  const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'c9c-empty-'))
  const out = execFileSync('node', [BIN, root], { encoding: 'utf8' })
  assert.match(out, /No Capacitor plugins found/)
})

test('--app checks the app build files even without node_modules, only on request', () => {
  const root = path.join(__dirname, 'fixtures', 'app')
  const run = (...args) => execFileSync('node', [BIN, root, ...args], { encoding: 'utf8' })
  assert.deepStrictEqual(JSON.parse(run('--format', 'json')), { target: '9.0.0', plugins: [] })
  const { app, plugins } = JSON.parse(run('--app', '--format', 'json'))
  assert.deepStrictEqual(plugins, [])
  assert.deepStrictEqual(app.findings.map(f => [f.rule, f.file, f.line]), [
    ['gradle-jcenter', 'android/build.gradle', 2],
    ['gradle-proguard-android-txt', 'android/app/build.gradle', 1],
    ['gradle-properties-agp-flags', 'android/gradle.properties', 1],
    ['spm-capacitor-swift-pm', 'ios/App/CapApp-SPM/Package.swift', 1]
  ])
  assert.match(run('--app'), /^APP\b[\s\S]*android\/build\.gradle:2/m)
  assert.match(run('--app', '--format', 'markdown'), /^### APP\b/m)
  assert.match(run('--app', '--format', 'github'), /^::error file=android\/build\.gradle,line=2,title=APP: gradle-jcenter::/m)
  assert.strictEqual(spawnSync('node', [BIN, root, '--app', '--fail-on', 'error']).status, 1)
})

test('--app skips app source and plugin-only rules and keeps plugins separate', () => {
  const root = fixture()
  write(root, 'android/app/src/main/java/App.java', '@NativePlugin class App {}')
  write(root, 'ios/App/App.swift', 'let x = CAPBridge.foo')
  write(root, 'android/build.gradle.kts', 'implementation("androidx.core:core-ktx:1.0")')
  const run = (...args) => spawnSync('node', [BIN, root, '--app', '--ignore', '@acme/old,peer-only,nested-plugin', '--format', 'json', ...args])
  const result = run('--fail-on', 'error')
  assert.strictEqual(result.status, 0)
  const { app, plugins } = JSON.parse(result.stdout)
  assert.deepStrictEqual(plugins.map(p => p.name), ['new-plugin'])
  assert.deepStrictEqual(app.findings.map(f => f.rule), ['gradle-core-ktx'])
  assert.strictEqual(run('--fail-on', 'warning').status, 1)
})

test('--ignore drops a plugin by name or by name@range', () => {
  const root = fixture()
  const names = (...args) => JSON.parse(execFileSync('node', [BIN, root, '--format', 'json', ...args], { encoding: 'utf8' })).plugins.map(p => p.name).sort()
  assert.deepStrictEqual(names(), ['@acme/old', 'nested-plugin', 'new-plugin', 'peer-only'])
  assert.deepStrictEqual(names('--ignore', '@acme/old'), ['nested-plugin', 'new-plugin', 'peer-only'])
  assert.deepStrictEqual(names('--ignore', '@acme/old@^8.0.0,peer-only'), ['nested-plugin', 'new-plugin'])
  assert.deepStrictEqual(names('--ignore', '@acme/old@^9.0.0'), ['@acme/old', 'nested-plugin', 'new-plugin', 'peer-only'])
  assert.deepStrictEqual(names('--ignore', ''), ['@acme/old', 'nested-plugin', 'new-plugin', 'peer-only'])
})

test('an ignored plugin no longer fails --fail-on', () => {
  const root = fixture()
  const run = (...args) => spawnSync('node', [BIN, root, '--fail-on', 'error', ...args], { encoding: 'utf8' }).status
  assert.strictEqual(run(), 1)
  assert.strictEqual(run('--ignore', '@acme/old,peer-only,nested-plugin'), 0)
})

test('the ignore list can live in .capacitor9-check.json at the app root', () => {
  const root = fixture()
  fs.writeFileSync(path.join(root, '.capacitor9-check.json'), JSON.stringify({ ignore: ['peer-only', '@acme/old@<9', 3] }))
  const out = JSON.parse(execFileSync('node', [BIN, root, '--format', 'json'], { encoding: 'utf8' }))
  assert.deepStrictEqual(out.plugins.map(p => p.name).sort(), ['nested-plugin', 'new-plugin'])
  fs.writeFileSync(path.join(root, '.capacitor9-check.json'), '{not json')
  assert.strictEqual(JSON.parse(execFileSync('node', [BIN, root, '--format', 'json'], { encoding: 'utf8' })).plugins.length, 4)
})

test('action.yml passes its ignore input to --ignore', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', 'action.yml'), 'utf8')
  assert.match(yml, /^  ignore:/m)
  assert.match(yml, /C9C_IGNORE: \$\{\{ inputs\.ignore \}\}/)
  assert.match(yml, /--ignore "\$C9C_IGNORE"/)
})

test('Yarn Plug’n’Play project explains unsupported layout and exits 2 in every format', () => {
  const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'c9c-pnp-'))
  try {
    fs.writeFileSync(path.join(root, '.pnp.cjs'), 'throw Error("PnP loader must never be executed")')
    for (const format of ['text', 'json', 'github', 'markdown', 'sarif']) {
      const result = spawnSync('node', [BIN, root, '--format', format], { encoding: 'utf8' })
      assert.strictEqual(result.status, 2)
      assert.match(result.stderr, /Yarn Plug.n.Play/)
      assert.match(result.stderr, /nodeLinker: node-modules/)
      assert.match(result.stderr, /yarn install/)
      assert.strictEqual(result.stdout, '')
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
