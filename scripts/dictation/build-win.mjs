#!/usr/bin/env node
/**
 * Builds Windows dictation's helper (src/main/dictation/native-win/main.cpp) into build/dictation-win/, on this Mac:
 * Zig cross-compiles whisper.cpp + miniaudio into two static .exe files (no DLLs, no Visual C++ runtime needed).
 * helm-dictation.exe runs on any x64 processor; helm-dictation-avx2.exe is the fast one it hands over to. Both are COMMITTED.
 * Every download is pinned and its checksum checked. The cache stays in .cache/ (gitignored).
 *
 *   npm run dictation:build:win            rebuild only if the sources changed
 *   npm run dictation:build:win -- --force rebuild anyway
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const outDir = join(root, 'build', 'dictation-win')
const cache = join(root, '.cache', 'dictation-win')
const source = join(root, 'src', 'main', 'dictation', 'native-win', 'main.cpp')

const ZIG = { version: '0.17.1', url: 'https://ziglang.org/download/0.17.1/zig-aarch64-macos-0.17.1.tar.xz', sha256: '75f1bc7a1e9852f17ec9a0c1895f767c4ec56d46bc8a834920eece1d0359dd8d' }
const WHISPER = { version: '1.9.5', url: 'https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.9.5.tar.gz', sha256: 'ff1a9053feb509ff9d7729703355541ae9690073a6b1c40eb692c962e0dc1720' }
const MINIAUDIO = { version: '0.11.26', url: 'https://raw.githubusercontent.com/mackron/miniaudio/0.11.26/miniaudio.h', sha256: '6b376c7fbb1352ba1e0e432ab66069b335ea9405e45cb6c30b97ef0f3c9c3e0e' }

const LLAMA = { version: '0.9.0', url: 'https://github.com/ggml-org/llama.cpp/archive/refs/tags/v0.9.0.tar.gz', sha256: '5d0f1aaf55fd8629c29a55e81b7cb63b80239f83c33a580963071204896836a8' }
const smartSource = join(root, 'src', 'main', 'dictation', 'native-win', 'smart.cpp')

const VARIANTS = [
  { exe: 'helm-dictation.exe', dir: 'base', define: [], ggml: ['-DGGML_AVX=OFF', '-DGGML_AVX2=OFF', '-DGGML_FMA=OFF', '-DGGML_F16C=OFF', '-DGGML_SSE42=OFF', '-DGGML_BMI2=OFF'] },
  { exe: 'helm-dictation-avx2.exe', dir: 'avx2', define: ['-DHELM_AVX2=1'], ggml: ['-DGGML_AVX=ON', '-DGGML_AVX2=ON', '-DGGML_FMA=ON', '-DGGML_F16C=ON', '-DGGML_SSE42=ON', '-DGGML_BMI2=OFF'] }
]

export const sourceHash = () => {
  const h = createHash('sha256')
  h.update(readFileSync(source))
  h.update(readFileSync(smartSource))
  h.update(JSON.stringify({ ZIG, WHISPER, MINIAUDIO, LLAMA, VARIANTS }))
  return h.digest('hex')
}

const sha = (f) =>
  new Promise((res, rej) => {
    const h = createHash('sha256')
    createReadStream(f).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej)
  })

async function fetchPinned(item, file) {
  if (existsSync(file) && (await sha(file)) === item.sha256) return file
  console.log(`downloading ${item.url}`)
  execFileSync('curl', ['-sSL', '--fail', '-m', '280', '-o', file, item.url], { stdio: 'inherit' })
  const got = await sha(file)
  if (got !== item.sha256) throw new Error(`${file}: checksum ${got}, expected ${item.sha256}`)
  return file
}

function zigWrapper(zig, name, sub, target) {
  const file = join(cache, 'bin', name)
  writeFileSync(file, `#!/bin/sh\nexec "${zig}" ${sub}${target ? ` -target ${target}` : ''} "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

export async function build({ force = false } = {}) {
  const hashFile = join(outDir, 'source.sha256')
  const want = sourceHash()
  if (!force && existsSync(hashFile) && readFileSync(hashFile, 'utf8').trim() === want && [...VARIANTS.map((v) => v.exe), 'helm-smart.exe'].every((e) => existsSync(join(outDir, e)))) {
    console.log('dictation (Windows): sources unchanged, keeping the committed build')
    return
  }
  mkdirSync(join(cache, 'bin'), { recursive: true })
  await fetchPinned(ZIG, join(cache, 'zig.tar.xz'))
  await fetchPinned(WHISPER, join(cache, 'whisper.tar.gz'))
  await fetchPinned(MINIAUDIO, join(cache, 'miniaudio.h'))
  const zigDir = join(cache, 'zig')
  if (!existsSync(join(zigDir, 'zig'))) {
    mkdirSync(zigDir, { recursive: true })
    execFileSync('tar', ['xf', join(cache, 'zig.tar.xz'), '-C', zigDir, '--strip-components=1'])
  }
  const whisperDir = join(cache, 'whisper')
  if (!existsSync(join(whisperDir, 'CMakeLists.txt'))) {
    mkdirSync(whisperDir, { recursive: true })
    execFileSync('tar', ['xzf', join(cache, 'whisper.tar.gz'), '-C', whisperDir, '--strip-components=1'])
  }
  const zig = join(zigDir, 'zig')
  const target = 'x86_64-windows-gnu'
  const cc = zigWrapper(zig, 'zig-cc', 'cc', target)
  const cxx = zigWrapper(zig, 'zig-cxx', 'c++', target)
  const ar = zigWrapper(zig, 'zig-ar', 'ar')
  const ranlib = zigWrapper(zig, 'zig-ranlib', 'ranlib')
  mkdirSync(outDir, { recursive: true })
  // Asserts carry their source path. Without this the exe would hold this Mac's home folder, which the release check refuses.
  const mapFlags = `-ffile-prefix-map=${root}=helm -fmacro-prefix-map=${root}=helm -fdebug-prefix-map=${root}=helm`
  const env = { ...process.env, ZIG_GLOBAL_CACHE_DIR: join(cache, 'zig-cache'), ZIG_LOCAL_CACHE_DIR: join(cache, 'zig-cache') }
  for (const v of VARIANTS) {
    const b = join(cache, `build-${v.dir}`)
    rmSync(b, { recursive: true, force: true })
    console.log(`building whisper.cpp ${WHISPER.version} (${v.dir})`)
    execFileSync('cmake', [
      '-S', whisperDir, '-B', b,
      '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_SYSTEM_NAME=Windows', '-DCMAKE_SYSTEM_PROCESSOR=AMD64',
      `-DCMAKE_C_COMPILER=${cc}`, `-DCMAKE_CXX_COMPILER=${cxx}`, `-DCMAKE_AR=${ar}`, `-DCMAKE_RANLIB=${ranlib}`,
      '-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY',
      `-DCMAKE_C_FLAGS=${mapFlags}`, `-DCMAKE_CXX_FLAGS=${mapFlags}`,
      '-DCMAKE_POLICY_VERSION_MINIMUM=3.5',
      '-DBUILD_SHARED_LIBS=OFF', '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_EXAMPLES=OFF', '-DWHISPER_BUILD_SERVER=OFF',
      '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF', '-DGGML_BACKEND_DL=OFF',
      ...v.ggml
    ], { stdio: 'inherit', env })
    execFileSync('cmake', ['--build', b, '--config', 'Release', '-j', '8', '--target', 'whisper'], { stdio: 'inherit', env })
    const libs = ['src/libwhisper.a', 'ggml/src/ggml.a', 'ggml/src/ggml-cpu.a', 'ggml/src/ggml-base.a'].map((l) => join(b, l))
    for (const l of libs) if (!existsSync(l)) throw new Error(`missing ${l}`)
    const outFile = join(b, v.exe)
    console.log(`linking ${v.exe}`)
    execFileSync(cxx, [
      '-O2', '-std=c++17', '-DNDEBUG', '-Wno-deprecated-literal-operator', ...v.define,
      `-I${cache}`, `-I${join(whisperDir, 'include')}`, `-I${join(whisperDir, 'ggml', 'include')}`, `-I${join(whisperDir, 'examples')}`,
      ...mapFlags.split(' '), source, '-Wl,--start-group', ...libs, '-Wl,--end-group',
      '-static', '-s', '-lole32', '-luuid', '-lavrt', '-lwinmm', '-ladvapi32', '-o', outFile
    ], { stdio: 'inherit', env })
    copyFileSync(outFile, join(outDir, v.exe))
    console.log(`${v.exe}: ${(statSync(outFile).size / 1048576).toFixed(1)} MB`)
  }
  await buildSmart({ zig, cc, cxx, ar, ranlib, env, mapFlags, whisperDir })
  writeFileSync(hashFile, `${want}\n`)
}

/** The smart pass's model runner: llama.cpp, AVX2 only (without it the smart pass is too slow to be useful). */
async function buildSmart({ cc, cxx, ar, ranlib, env, mapFlags, whisperDir }) {
  await fetchPinned(LLAMA, join(cache, 'llama.tar.gz'))
  const llamaDir = join(cache, 'llama')
  if (!existsSync(join(llamaDir, 'CMakeLists.txt'))) {
    mkdirSync(llamaDir, { recursive: true })
    execFileSync('tar', ['xzf', join(cache, 'llama.tar.gz'), '-C', llamaDir, '--strip-components=1'])
  }
  const b = join(cache, 'build-smart')
  rmSync(b, { recursive: true, force: true })
  console.log(`building llama.cpp ${LLAMA.version}`)
  execFileSync('cmake', [
    '-S', llamaDir, '-B', b,
    '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_SYSTEM_NAME=Windows', '-DCMAKE_SYSTEM_PROCESSOR=AMD64',
    `-DCMAKE_C_COMPILER=${cc}`, `-DCMAKE_CXX_COMPILER=${cxx}`, `-DCMAKE_AR=${ar}`, `-DCMAKE_RANLIB=${ranlib}`,
    '-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY', '-DCMAKE_POLICY_VERSION_MINIMUM=3.5',
    `-DCMAKE_C_FLAGS=${mapFlags}`, `-DCMAKE_CXX_FLAGS=${mapFlags}`,
    '-DBUILD_SHARED_LIBS=OFF', '-DLLAMA_BUILD_TESTS=OFF', '-DLLAMA_BUILD_EXAMPLES=OFF', '-DLLAMA_BUILD_TOOLS=OFF', '-DLLAMA_BUILD_SERVER=OFF', '-DLLAMA_BUILD_COMMON=OFF', '-DLLAMA_CURL=OFF',
    '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF', '-DGGML_BACKEND_DL=OFF', '-DGGML_AVX=ON', '-DGGML_AVX2=ON', '-DGGML_FMA=ON', '-DGGML_F16C=ON', '-DGGML_SSE42=ON', '-DGGML_BMI2=OFF'
  ], { stdio: 'inherit', env })
  execFileSync('cmake', ['--build', b, '--config', 'Release', '-j', '8', '--target', 'llama'], { stdio: 'inherit', env })
  const libs = ['src/libllama.a', 'ggml/src/ggml.a', 'ggml/src/ggml-cpu.a', 'ggml/src/ggml-base.a'].map((l) => join(b, l))
  for (const l of libs) if (!existsSync(l)) throw new Error(`missing ${l}`)
  const outFile = join(b, 'helm-smart.exe')
  execFileSync(cxx, [
    '-O2', '-std=c++17', '-DNDEBUG', '-Wno-deprecated-literal-operator',
    `-I${join(llamaDir, 'include')}`, `-I${join(llamaDir, 'ggml', 'include')}`, `-I${join(whisperDir, 'examples')}`,
    ...mapFlags.split(' '), smartSource, '-Wl,--start-group', ...libs, '-Wl,--end-group',
    '-static', '-s', '-o', outFile
  ], { stdio: 'inherit', env })
  copyFileSync(outFile, join(outDir, 'helm-smart.exe'))
  console.log(`helm-smart.exe: ${(statSync(outFile).size / 1048576).toFixed(1)} MB`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await build({ force: process.argv.includes('--force') })
}
