/**
 * The names a person meets outside the app's own windows: Activity Monitor and Force Quit on the Mac, Task Manager and
 * a file's properties on Windows. after-pack.cjs uses this for the standard edition; the paths stay what updates expect.
 */
const { execFileSync } = require('node:child_process')
const { existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

/**
 * Renames the app's program and leaves the old name as a link to it: scheduled tasks written by an installed version
 * start Contents/MacOS/<from>, and macOS shows the name of the file the link leads to. Before the app is sealed.
 */
function renameMacProgram(app, from, to) {
  const dir = join(app, 'Contents', 'MacOS')
  if (!existsSync(join(dir, from))) throw new Error(`${from} is missing from ${dir}.`)
  renameSync(join(dir, from), join(dir, to))
  symlinkSync(to, join(dir, from))
  execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleExecutable', '-string', to, join(app, 'Contents', 'Info.plist')])
}

/** Gives a Windows program the description Task Manager shows; without one it shows the file name. */
function describeExe(file, description, version) {
  const { NtExecutable, NtExecutableResource, Resource } = require('resedit')
  const exe = NtExecutable.from(readFileSync(file))
  const res = NtExecutableResource.from(exe)
  const info = Resource.VersionInfo.createEmpty()
  const [major = 0, minor = 0, micro = 0] = version.split('-')[0].split('.').map(Number)
  info.setFileVersion(major, minor, micro, 0, 1033)
  info.setProductVersion(major, minor, micro, 0, 1033)
  info.setStringValues({ lang: 1033, codepage: 1200 }, { FileDescription: description, ProductName: 'Tinihero', FileVersion: version, ProductVersion: version })
  info.outputToResourceEntries(res.entries)
  res.outputResource(exe)
  writeFileSync(file, Buffer.from(exe.generate()))
}

module.exports = { describeExe, renameMacProgram }
