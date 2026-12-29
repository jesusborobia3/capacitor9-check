# capacitor9-check

Capacitor 9 (released 2026-11-30) removed a long list of Android and iOS APIs that plugins use, moved to AGP 9 and Gradle 9, switched the Swift package from `capacitor-swift-pm` to `capacitor`, made the Cordova layer optional and turned R8 on for release builds.

Plenty of plugins declare `@capacitor/core >=8.0.0`, so npm installs them on Capacitor 9 without a word, and then the Android or iOS build fails. This tool reads the native code and build files that ship inside each plugin's npm package and tells you which plugins still use something Capacitor 9 removed.

```
npx github:jesusborobia3/capacitor9-check            # in your app, after npm ci
npx github:jesusborobia3/capacitor9-check --format json
```

Sample output (real packages, 2026-12-12, trimmed):

```
OK     @capacitor-community/admob@9.0.0  (peer >=9.0.0 admits target; 0 errors, 0 warnings)
BREAKS @capacitor-community/barcode-scanner@4.0.1  (peer ^5.0.0 excludes target; 7 errors, 2 warnings)
       x node_modules/@capacitor-community/barcode-scanner/android/build.gradle:11  jcenter() is gone in Gradle 9. Fix: mavenCentral()
       x node_modules/@capacitor-community/barcode-scanner/android/build.gradle:33  AGP 9 removed proguard-android.txt. Fix: getDefaultProguardFile('proguard-android-optimize.txt')
       ...
SPM    @capacitor-community/sqlite@8.1.1  (peer >=8.0.0 admits target; 1 errors, 3 warnings)
       x node_modules/@capacitor-community/sqlite/Package.swift:13 (+2 more)  Package.swift still depends on capacitor-swift-pm (breaks iOS apps that use Swift Package Manager). Fix: ...
```

Yarn Plug'n'Play installs (`.pnp.cjs`) are not supported. The CLI reports this on stderr and exits with code 2 instead of returning an empty scan. Set `nodeLinker: node-modules` in `.yarnrc.yml`, run `yarn install`, and then rerun the check.

## Checking your app's build files

Run `npx github:jesusborobia3/capacitor9-check --app` to also check `android/build.gradle`, `android/app/build.gradle` (including their `.kts` variants), `android/gradle.properties` and `ios/App/CapApp-SPM/Package.swift`. Missing files are skipped. The plugin source checks do not run on the app's code.

Results appear under **APP** (a separate `app` object in JSON) and count towards `--fail-on`, not the plugin totals. Without `--app` only installed plugins are checked.

## Patching a plugin while you wait for a fix

For [`capacitor-datawedge@0.3.5`](https://jesusborobia3.github.io/capacitor9-check/#capacitor-datawedge), the only error is the ProGuard file that AGP 9 removed. In your app, run `npm install --save-dev patch-package`, then edit `node_modules/capacitor-datawedge/android/build.gradle` as shown below.

```diff
-            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
+            proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'
```

Run `npx patch-package capacitor-datawedge` to save the change. Add `postinstall` to the `scripts` in your app's `package.json` (or append ` && patch-package` to an existing `postinstall`).

```json
{
  "scripts": {
    "postinstall": "patch-package"
  }
}
```

Commit `patches/capacitor-datawedge+0.3.5.patch`, `package.json` and `package-lock.json`. Run `npm ci` with dev dependencies and install scripts enabled, then rerun the check. The plugin now reports zero errors and two warnings.

Open a PR with the same one-line change in the plugin's repository. Remove the patch when you upgrade to a release that includes the fix.

## GitHub Action

```yaml
- run: npm ci
- uses: jesusborobia3/capacitor9-check@v0
  with:
    fail-on: error   # error | warning | none (default)
```

Each finding becomes an annotation on the file inside `node_modules`.

### SARIF output

Generate a SARIF 2.1.0 file for a code-scanning consumer:

```sh
npx github:jesusborobia3/capacitor9-check --format sarif > capacitor9.sarif
```

The report contains one result per file finding, including app findings when `--app` is set, with project-relative paths and line numbers. You can pass the report to a SARIF uploader such as `github/codeql-action/upload-sarif` in a repository with code scanning enabled. Peer-only incompatibilities do not have a file finding and are not included; `--fail-on` still takes them into account.

### Skipping plugins you already patched

Skip a plugin by name, or by `name@range` (the range is matched against the installed version):

```yaml
- uses: jesusborobia3/capacitor9-check@v0
  with:
    ignore: some-plugin,@acme/old@^8.0.0
```

On the command line use `--ignore some-plugin` (repeatable or comma separated). The same list can live in `.capacitor9-check.json` at the app root: `{ "ignore": ["some-plugin", "@acme/old@^8.0.0"] }`.

## What it checks

All rules come from the official guides: [plugins 9.0](https://capacitorjs.com/docs/updating/plugins/9-0) and [apps 9.0](https://capacitorjs.com/docs/updating/9-0). The list is in [`src/rules.js`](src/rules.js).

- **error**: the guide removes the API or says the change is required.
  - Android: `@NativePlugin`, `saveCall`, `getSavedCall()`, `freeSavedCall`, `hasPermission`, `pluginRequestPermission(s)`, `startActivityForResult(call, intent, int)`, `CapConfig` constructor and getters, `PluginCall.save/isSaved/isReleased/hasOption`, `getConfigValue`, `CAPACITOR_HTTPS_INTERCEPTOR_START`, the 3-argument `MessageHandler`.
  - iOS: `CAPBridge`, the removed `CAPBridgeProtocol` methods (`getWebView()`, `isSimulator()`, `presentVC`…), `CAPNotifications`, `PluginResultData`/`PluginCallErrorData`/`JSResultBody`, `hasOption`, `getConfigValue`, `getPluginConfigValue`, `getPortablePath`, `cordovaConfiguration:`, `httpsInterceptorStartIdentifier`.
  - Build: `jcenter()`, `proguard-android.txt`, the standalone Kotlin plugin, the scaffold namespace `com.mycompany.plugins.example`, AGP 9 opt-out flags in `gradle.properties`, `capacitor-swift-pm` in `Package.swift`.
- **warning**: may break depending on the app. References to the Cordova layer, the unconditional `Cordova` SPM product, `core-ktx`, `project.hasProperty` (an error in Gradle 10), and no `consumerProguardFiles` (R8 now runs in release).
- **SPM**: the only error is `capacitor-swift-pm` in `Package.swift`. That breaks iOS apps that pull plugins with Swift Package Manager; apps on CocoaPods still build. `--fail-on error` counts it.
- **peer**: `peerDependencies["@capacitor/core"]` excludes 9.0.0, so `npm install` fails with ERESOLVE.

## Index of community plugins

Browse it at **https://jesusborobia3.github.io/capacitor9-check/**: one row per plugin with its verdict, peer range and findings (file and line inside the npm package), filters by verdict, official vs community and "installs without warning", and an anchor per plugin (`#capacitor-community/sqlite`). The CLI prints that link next to every plugin that is not clean. [`feed.xml`](https://jesusborobia3.github.io/capacitor9-check/feed.xml) is an RSS of verdict changes between weekly runs (a plugin ships a fix, or a new plugin with problems enters the top 300).

[`data/index.json`](data/index.json) holds the result of scanning the latest npm release of the 300 most downloaded Capacitor plugins (npm keywords `capacitor-plugin` and `capacitor`, packages with native `android/` or `ios/` code). It is rebuilt every Wednesday by [`weekly.yml`](.github/workflows/weekly.yml) with `node index/build.js`.

First pass, 2026-12-12:

| Verdict | Plugins | Weekly downloads |
|---|---|---|
| OK | 145 (33 of them official `@capacitor/*`) | 43.3 M |
| WARN (may break, depends on the app) | 16 | 1.7 M |
| SPM (only `capacitor-swift-pm` in `Package.swift`: breaks iOS apps that use Swift Package Manager, CocoaPods apps still build) | 53 | 5.7 M |
| BREAKS (removed Android/iOS API or build setting) | 83 | 2.9 M |
| PEER (clean code, peer range excludes 9) | 3 | 0.03 M |

63 of the 83 BREAKS plugins declare a peer range that admits Capacitor 9 (mostly `>=8.0.0`), so npm installs them without a warning. The most common causes are `proguard-android.txt` (65 plugins), the standalone Kotlin Gradle plugin (24) and `jcenter()` (7).

## Limits

It is a text search over the plugin's own files, with comments and string contents stripped. It does not compile anything, so "uses a removed API" means the build will very likely fail, not that it was observed failing. A plugin marked OK can still break for reasons the guides don't list. Test folders and examples are skipped.

## License

MIT
