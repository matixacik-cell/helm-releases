/**
 * electron-builder afterPack hook: copy the staged Pi engine (build/pi, from
 * scripts/stage-pi.mjs) into the app's resources folder, node_modules included
 * (extraResources always leaves node_modules out). Mac: Helm.app/Contents/Resources/pi,
 * Windows: resources\pi. Fails the build if Pi is not staged.
 * Mac: the last step seals the finished app (scripts/lib/mac-seal.cjs) and fails the build if it does not verify.
 */
const { chmodSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { describeExe, renameMacProgram } = require('./lib/app-names.cjs')
const { MAC_HELPERS, sealApp } = require('./lib/mac-seal.cjs')

exports.default = async function afterPack(context) {
  const src = join(context.packager.projectDir, 'build', 'pi')
  if (!existsSync(join(src, 'dist', 'bundle', 'cli.js'))) throw new Error('Pi is not staged: run `node scripts/stage-pi.mjs` first.')
  const name = context.packager.appInfo.productFilename
  const resources =
    context.electronPlatformName === 'darwin' ? join(context.appOutDir, `${name}.app`, 'Contents', 'Resources') : join(context.appOutDir, 'resources')

  const dest = join(resources, 'pi')
  rmSync(dest, { recursive: true, force: true })
  cpSync(src, dest, { recursive: true })
  console.log(`  • bundled Pi  to=${dest}`)

  // The native tools are optional: without them the shims and the task monitor use the old way.
  const toolsName = context.electronPlatformName === 'win32' ? 'helm-tools.exe' : 'helm-tools'
  const tools = join(context.packager.projectDir, 'native', 'helm-tools', 'target', 'release', toolsName)
  if (existsSync(tools)) {
    // The name people meet (src/shared/edition.ts TOOLS_NAME). The program does not care what its file is called.
    const toolsDest = join(resources, 'native', toolsName.replace('helm', 'tinihero'))
    cpSync(tools, toolsDest)
    chmodSync(toolsDest, 0o755)
    // Ad hoc with a fixed identifier, like the two helper apps (no macOS permission hangs on this one).
    if (context.electronPlatformName === 'darwin') {
      execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'com.matixacik.helm.tools', toolsDest])
      execFileSync('codesign', ['--verify', '--strict', toolsDest])
    }
    console.log(`  • native tools  to=${toolsDest}`)
  } else {
    console.log('  • native tools not built (npm run native:build): the shipped tools use Node')
  }

  // The Heroes' program for a Linux computer: the app uploads and installs it by itself (src/main/hero-computer).
  execFileSync(process.execPath, [join(context.packager.projectDir, 'scripts', 'dots-vm', 'pack.mjs'), `--archive=${join(resources, 'heroes-computer.tgz')}`], { stdio: 'inherit' })

  // Terminal panel: node-pty's native files sit outside the asar. Its Mac helper
  // (spawn-helper) ships without the run bit in node-pty 1.1.0; without it no shell starts.
  const pty = join(resources, 'app.asar.unpacked', 'node_modules', 'node-pty', 'prebuilds')
  const native = context.electronPlatformName === 'darwin' ? join(pty, `darwin-${context.arch === 3 ? 'arm64' : 'x64'}`) : join(pty, 'win32-x64')
  if (!existsSync(join(native, 'pty.node'))) throw new Error(`node-pty's native module is missing from the package (${native}).`)
  if (context.electronPlatformName === 'darwin') {
    chmodSync(join(native, 'spawn-helper'), 0o755)
    console.log(`  • node-pty spawn-helper executable  dir=${native}`)
  } else {
    // conpty/ = the terminal layer Helm's shells run on (src/main/terminal/manager.ts): without it programs get no mouse.
    for (const f of ['conpty.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe']) {
      if (!existsSync(join(native, f))) throw new Error(`node-pty ${f} is missing from the Windows package.`)
    }
  }

  // Computer use: the helper app must be packed byte for byte (same code signature = the
  // permissions macOS gave it survive this update). Check its cdhash and the run bit.
  if (context.electronPlatformName === 'darwin') {
    // Without it the saved logins would quietly be unavailable.
    const seal = join(resources, 'helm-seal')
    if (!existsSync(seal)) throw new Error('helm-seal is missing from the package (run `npm run reader:build`).')
    chmodSync(seal, 0o755)
    for (const h of MAC_HELPERS) {
      const helperApp = join(resources, h.app)
      const exe = join(helperApp, 'Contents', 'MacOS', h.exe)
      if (!existsSync(exe)) throw new Error(`${h.app} is missing from the package (run \`npm run computer:build\` and \`npm run dictation:build\`).`)
      chmodSync(exe, 0o755)
      const out = execFileSync('/bin/sh', ['-c', 'codesign -dvvv "$1" 2>&1', 'sh', helperApp], { encoding: 'utf8' })
      const got = /CDHash=([0-9a-f]+)/.exec(out)?.[1]
      const want = readFileSync(join(context.packager.projectDir, h.pinned), 'utf8').trim()
      if (got !== want) throw new Error(`${h.app}'s signature changed while packing (cdhash ${got} != ${want}).`)
      console.log(`  • ${h.app}  cdhash=${got}`)
    }
    renameMacProgram(join(context.appOutDir, `${name}.app`), name, context.packager.appInfo.productName)
  }

  // Windows dictation's programs: without them the app would quietly have no mic button or no smart pass.
  if (context.electronPlatformName === 'win32') {
    for (const f of ['helm-dictation.exe', 'helm-dictation-avx2.exe', 'helm-smart.exe']) {
      if (!existsSync(join(resources, 'dictation', f))) throw new Error(`${f} is missing from the package (run \`npm run dictation:build:win\`).`)
    }
    const { version } = context.packager.appInfo
    for (const f of ['helm-dictation.exe', 'helm-dictation-avx2.exe', 'helm-smart.exe']) describeExe(join(resources, 'dictation', f), 'Tinihero Dictation', version)
    const packed = join(resources, 'native', 'tinihero-tools.exe')
    if (existsSync(packed)) describeExe(packed, 'Tinihero Tools', version)
  }

  // Windows: electron-updater reads resources/app-update.yml (feed + its download cache name).
  // electron-builder writes it only for the nsis target; the app is packed as `dir` first
  // (the installer is made on the Windows PC), so write it here from the publish config.
  if (context.electronPlatformName === 'win32') {
    const file = join(resources, 'app-update.yml')
    if (!existsSync(file)) {
      const publish = context.packager.config.publish
      const url = (Array.isArray(publish) ? publish[0] : publish)?.url
      if (!url) throw new Error('config/electron-builder.yml has no publish url for the updater.')
      const name = String(context.packager.appInfo.name).toLowerCase()
      writeFileSync(file, `provider: generic\nurl: ${url}\nupdaterCacheDirName: ${name}-updater\n`)
      console.log(`  • wrote app-update.yml  url=${url}`)
    }
  }

  // Mac, always last: nothing may change inside the app after this. (electron-builder writes the Mac's
  // app-update.yml before this hook, and with identity: null it signs nothing afterwards.)
  if (context.electronPlatformName === 'darwin') {
    const app = join(context.appOutDir, `${name}.app`)
    const signed = sealApp(app)
    for (const h of MAC_HELPERS) {
      const want = readFileSync(join(context.packager.projectDir, h.pinned), 'utf8').trim()
      const out = execFileSync('/bin/sh', ['-c', 'codesign -dvvv "$1" 2>&1', 'sh', join(resources, h.app)], { encoding: 'utf8' })
      if (/CDHash=([0-9a-f]+)/.exec(out)?.[1] !== want) throw new Error(`Sealing the app changed the signature of ${h.app}.`)
    }
    console.log(`  • sealed ${name}.app  signed=${signed.length} parts, verified`)
  }
}
