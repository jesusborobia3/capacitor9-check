'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { kindOf, stripComments, scanText, scanPackage, scanProject, peerVerdict, dedupe } = require('../src/scan')
const { rules } = require('../src/rules')
const { fixture } = require('./fixture')

function ids (found) { return found.map(f => f.rule).sort() }

const { write } = require('./fixture')

test('kindOf', () => {
  assert.strictEqual(kindOf('android/src/main/java/a/B.java'), 'android-src')
  assert.strictEqual(kindOf('android/src/main/java/a/B.kt'), 'android-src')
  assert.strictEqual(kindOf('ios/Sources/P/P.swift'), 'ios-src')
  assert.strictEqual(kindOf('ios/Plugin/Plugin.m'), 'ios-src')
  assert.strictEqual(kindOf('android/build.gradle'), 'gradle')
  assert.strictEqual(kindOf('android/build.gradle.kts'), 'gradle')
  assert.strictEqual(kindOf('Package.swift'), 'spm')
  assert.strictEqual(kindOf('android/gradle.properties'), 'gradle-properties')
  assert.strictEqual(kindOf('dist/esm/index.js'), null)
  assert.strictEqual(kindOf('src/B.java'), null)
})

test('stripComments keeps URLs in strings and line numbers', () => {
  const src = 'a // saveCall(x)\nurl "https://jitpack.io" /* jcenter()\n */ b'
  const out = stripComments(src)
  assert.ok(out.includes('"https://jitpack.io"'))
  assert.ok(!out.includes('saveCall'))
  assert.ok(!out.includes('jcenter'))
  assert.strictEqual(out.split('\n').length, src.split('\n').length)
})

test('every rule has the fields the CLI prints', () => {
  const seen = new Set()
  for (const r of rules) {
    assert.ok(r.id && r.message && r.fix && r.guide && r.re instanceof RegExp, r.id)
    assert.ok(['error', 'warning'].includes(r.severity), r.id)
    assert.ok(!seen.has(r.id), 'duplicate ' + r.id)
    seen.add(r.id)
  }
})

test('android removed APIs', () => {
  const java = `
@NativePlugin(name = "X")
public class X extends Plugin {
  void a(PluginCall call) {
    saveCall(call);
    PluginCall c = getSavedCall();
    freeSavedCall();
    if (!hasPermission(Manifest.permission.CAMERA)) pluginRequestPermission(Manifest.permission.CAMERA, 1);
    startActivityForResult(call, intent, REQUEST_PICK);
    if (call.hasOption("x")) {}
    String v = (String) getConfigValue("key");
    call.save();
  }
}`
  assert.deepStrictEqual(ids(scanText('android/src/main/java/X.java', java)), [
    'android-activity-result-int', 'android-call-save', 'android-free-saved-call', 'android-get-saved-call',
    'android-has-permission', 'android-native-plugin', 'android-plugin-request-permission', 'android-save-call',
    'call-has-option', 'get-config-value'
  ])
})

test('android replacements are not flagged', () => {
  const java = `
@CapacitorPlugin(name = "X")
public class X extends Plugin {
  void a(PluginCall call) {
    bridge.saveCall(call);
    call.setKeepAlive(true);
    PluginCall c = bridge.getSavedCall(id);
    startActivityForResult(call, intent, "pickResult");
    startActivityForResult(call, intent, callbackName);
    ContextCompat.checkSelfPermission(ctx, p);
    getPermissionState("camera");
    // saveCall(call); in a comment
    String s = "saveCall(call)";
  }
  public void startActivityForResult(final PluginCall call, Intent intent, String callbackName) {}
}`
  assert.deepStrictEqual(ids(scanText('android/src/main/java/X.java', java)), [])
})

test('ios removed APIs and their replacements', () => {
  const swift = `
let wv = bridge?.getWebView()
NotificationCenter.default.addObserver(forName: CAPBridge.statusBarTappedNotification, object: nil, queue: nil) { _ in }
let v = getConfigValue("x") as? String
var data: PluginResultData = [:]
if call.hasOption("y") {}
`
  assert.deepStrictEqual(ids(scanText('ios/Sources/P/P.swift', swift)), [
    'call-has-option', 'get-config-value', 'ios-bridge-methods', 'ios-capbridge', 'ios-result-typealiases'
  ])
  const ok = 'let wv = bridge?.webView\nlet c = getConfig().getString("x")\nvar d: PluginCallResultData = [:]\n'
  assert.deepStrictEqual(ids(scanText('ios/Sources/P/P.swift', ok)), [])
})

test('gradle, properties and Package.swift', () => {
  const gradle = `
buildscript { repositories { jcenter() } dependencies { classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlin_version" } }
apply plugin: 'kotlin-android'
ext { v = project.hasProperty('v') ? rootProject.ext.v : '1' }
android {
  namespace "com.mycompany.plugins.example"
  buildTypes { release { proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro' } }
}
dependencies { implementation "androidx.core:core-ktx:1.13.0" }
`
  assert.deepStrictEqual(ids(dedupe(scanText('android/build.gradle', gradle))), [
    'gradle-core-ktx', 'gradle-jcenter', 'gradle-kotlin-android-plugin', 'gradle-proguard-android-txt',
    'gradle-project-has-property', 'gradle-scaffold-namespace'
  ])
  const good = `ext { v = rootProject.hasProperty('v') ? rootProject.ext.v : '1' }
repositories { mavenCentral(); maven { url "https://jitpack.io" } }
android { namespace = "io.example.myplugin"; buildTypes { release { proguardFiles getDefaultProguardFile('proguard-android-optimize.txt') } } }
`
  assert.deepStrictEqual(ids(scanText('android/build.gradle', good)), [])
  assert.deepStrictEqual(ids(scanText('android/gradle.properties', '# android.builtInKotlin=false\nandroid.builtInKotlin=false\n')), ['gradle-properties-agp-flags'])
  const spm = `dependencies: [.package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")],
targets: [.target(name: "P", dependencies: [.product(name: "Capacitor", package: "capacitor-swift-pm"), .product(name: "Cordova", package: "capacitor-swift-pm")])]`
  assert.deepStrictEqual(ids(dedupe(scanText('Package.swift', spm))), ['spm-capacitor-swift-pm', 'spm-cordova-product'])
  assert.deepStrictEqual(ids(scanText('Package.swift', '.package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")')), [])
})

test('dedupe keeps the first line and counts the rest', () => {
  const found = scanText('android/build.gradle', "a = project.hasProperty('a')\nb = project.hasProperty('b')\n")
  const d = dedupe(found)
  assert.strictEqual(d.length, 1)
  assert.strictEqual(d[0].line, 1)
  assert.strictEqual(d[0].count, 2)
})

test('peerVerdict', () => {
  assert.deepStrictEqual(peerVerdict({ peerDependencies: { '@capacitor/core': '^8.0.0' } }, '9.0.0'), { range: '^8.0.0', peer: 'excludes' })
  assert.deepStrictEqual(peerVerdict({ peerDependencies: { '@capacitor/core': '>=8.0.0' } }, '9.0.0'), { range: '>=8.0.0', peer: 'admits' })
  assert.deepStrictEqual(peerVerdict({}, '9.0.0'), { range: null, peer: 'none' })
})

test('scanProject on an npm layout', () => {
  const root = fixture()
  const res = scanProject(root)
  const byName = Object.fromEntries(res.map(r => [r.name, r]))
  assert.deepStrictEqual(Object.keys(byName).sort(), ['@acme/old', 'nested-plugin', 'new-plugin', 'peer-only'])
  assert.strictEqual(byName['@acme/old'].verdict, 'breaks-spm')
  assert.ok(byName['@acme/old'].findings.some(f => f.rule === 'r8-no-consumer-rules'))
  assert.strictEqual(byName['new-plugin'].verdict, 'ok')
  assert.strictEqual(byName['peer-only'].verdict, 'peer-only')
  assert.strictEqual(byName['nested-plugin'].verdict, 'breaks')
  assert.strictEqual(byName['nested-plugin'].path, 'node_modules/@acme/old/node_modules/nested-plugin')
})

test('scanProject reports nested plugin paths relative to a project that sits behind a symlink', () => {
  const root = fixture()
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'c9c-link-')), 'app')
  fs.symlinkSync(root, link, 'dir')
  const byName = Object.fromEntries(scanProject(link).map(r => [r.name, r]))
  assert.strictEqual(byName['nested-plugin'].path, 'node_modules/@acme/old/node_modules/nested-plugin')
  assert.strictEqual(byName['peer-only'].path, 'node_modules/peer-only')
})

test('scanPackage reports platforms', () => {
  const root = fixture()
  const r = scanPackage(path.join(root, 'node_modules/@acme/old'))
  assert.strictEqual(r.android, true)
  assert.strictEqual(r.ios, false)
  assert.strictEqual(r.peer, 'admits')
})

test('pnpm layout through .pnpm and symlinks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c9c-pnpm-'))
  const store = 'node_modules/.pnpm/p@1.0.0/node_modules/p'
  write(root, store + '/package.json', JSON.stringify({ name: 'p', version: '1.0.0', peerDependencies: { '@capacitor/core': '^7.0.0' }, capacitor: { android: { src: 'android' } } }))
  write(root, store + '/android/src/main/java/P.java', 'class P {}')
  fs.symlinkSync(path.join(root, store), path.join(root, 'node_modules/p'))
  const res = scanProject(root)
  assert.strictEqual(res.length, 1)
  assert.strictEqual(res[0].verdict, 'peer-only')
})


test('capacitor-swift-pm alone is breaks-spm; with another error it is breaks; peer exclusion wins over spm', () => {
  const { write } = require('./fixture')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap9-spm-'))
  const spm = '.package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")'
  write(root, 'a/package.json', JSON.stringify({ name: 'a', version: '1.0.0', peerDependencies: { '@capacitor/core': '>=8.0.0' } }))
  write(root, 'a/Package.swift', spm)
  write(root, 'a/android/build.gradle', 'repositories { jcenter() }\n')
  assert.strictEqual(scanPackage(path.join(root, 'a')).verdict, 'breaks')
  write(root, 'b/package.json', JSON.stringify({ name: 'b', version: '1.0.0', peerDependencies: { '@capacitor/core': '^8.0.0' } }))
  write(root, 'b/Package.swift', spm)
  assert.strictEqual(scanPackage(path.join(root, 'b')).verdict, 'peer-only')
  write(root, 'c/package.json', JSON.stringify({ name: 'c', version: '1.0.0', peerDependencies: { '@capacitor/core': '>=8.0.0' } }))
  write(root, 'c/Package.swift', spm)
  const c = scanPackage(path.join(root, 'c'))
  assert.strictEqual(c.verdict, 'breaks-spm')
  assert.strictEqual(c.errors, 1)
})
