#!/usr/bin/env node
// Local WeCom-tab build: copies an official Orca.app and swaps in this checkout's built desktop JS
// (out/main, out/preload, out/renderer). The WeCom tab is JS-only, so every native helper stays
// the official binary and no Swift or Rust toolchain is needed. Re-sign the result afterwards.
//
// usage: node graft-into-official-app.mjs --official <Orca.app> --dest <new Orca.app>
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { Readable } from 'node:stream'

const require = createRequire(import.meta.url)
const asar = require('@electron/asar')
const { minimatch } = require('minimatch')
const { asarUnpack: ASAR_UNPACK_PATTERNS } = require('../../electron-builder.config.cjs')

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const REPLACED_DIRS = ['out/main', 'out/preload', 'out/renderer']
// Official packages carry neither source maps nor Vite's build manifest.
const isShippedBuildFile = (relPath) =>
  !relPath.endsWith('.map') && !relPath.split('/').includes('.vite')

function argValue(name) {
  const index = process.argv.indexOf(`--${name}`)
  const value = index === -1 ? undefined : process.argv[index + 1]
  if (!value) {
    throw new Error(`Missing --${name}`)
  }
  return path.resolve(value)
}

function isReplaced(relPath) {
  return REPLACED_DIRS.some((dir) => relPath === dir || relPath.startsWith(`${dir}/`))
}

function isUnpackedByConfig(relPath) {
  return ASAR_UNPACK_PATTERNS.some((pattern) => minimatch(relPath, pattern, { dot: true }))
}

function officialEntries(officialAsar) {
  const entries = []
  let prunedUnpackedFiles = 0
  const walk = (node, dirPath) => {
    for (const [name, child] of Object.entries(node.files)) {
      const relPath = dirPath ? `${dirPath}/${name}` : name
      if (isReplaced(relPath)) {
        continue
      }
      if (child.files) {
        entries.push({ type: 'directory', path: relPath, unpacked: child.unpacked === true })
        walk(child, relPath)
      } else if (child.link) {
        throw new Error(`Unexpected symlink in the official app.asar: ${relPath}`)
      } else if (child.unpacked) {
        const source = path.join(`${officialAsar}.unpacked`, relPath)
        // The official header still lists files its packaging pruned after the archive was written.
        if (!fs.existsSync(source)) {
          prunedUnpackedFiles += 1
          continue
        }
        entries.push({
          type: 'file',
          path: relPath,
          unpacked: true,
          stat: fs.statSync(source),
          streamGenerator: () => fs.createReadStream(source)
        })
      } else {
        const content = asar.extractFile(officialAsar, relPath)
        entries.push({
          type: 'file',
          path: relPath,
          unpacked: false,
          stat: { mode: child.executable ? 0o755 : 0o644, size: content.length },
          streamGenerator: () => Readable.from([content])
        })
      }
    }
  }
  walk(asar.getRawHeader(officialAsar).header, '')
  return { entries, prunedUnpackedFiles }
}

function builtEntries() {
  const entries = []
  const walk = (relDir) => {
    entries.push({ type: 'directory', path: relDir, unpacked: false })
    const names = fs.readdirSync(path.join(REPO_ROOT, relDir)).sort()
    for (const name of names) {
      const relPath = `${relDir}/${name}`
      if (!isShippedBuildFile(relPath)) {
        continue
      }
      const source = path.join(REPO_ROOT, relPath)
      const stat = fs.statSync(source)
      if (stat.isDirectory()) {
        walk(relPath)
      } else {
        entries.push({
          type: 'file',
          path: relPath,
          unpacked: isUnpackedByConfig(relPath),
          stat,
          streamGenerator: () => fs.createReadStream(source)
        })
      }
    }
  }
  for (const dir of REPLACED_DIRS) {
    if (!fs.existsSync(path.join(REPO_ROOT, dir, 'index.js')) && dir !== 'out/renderer') {
      throw new Error(`${dir} is not built; run pnpm run build:electron-vite first`)
    }
    walk(dir)
  }
  return entries
}

const officialApp = argValue('official')
const destApp = argValue('dest')
if (fs.existsSync(destApp)) {
  throw new Error(`${destApp} already exists; remove it first`)
}
const officialAsar = path.join(officialApp, 'Contents/Resources/app.asar')
const destAsar = path.join(destApp, 'Contents/Resources/app.asar')
const builtVersion = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')
).version
const officialVersion = JSON.parse(asar.extractFile(officialAsar, 'package.json')).version
if (builtVersion !== officialVersion) {
  throw new Error(`This checkout is ${builtVersion} but the official app is ${officialVersion}`)
}

const official = officialEntries(officialAsar)
const built = builtEntries()

// APFS clone: the copy costs no space until files change.
execFileSync('cp', ['-Rc', officialApp, destApp], { stdio: 'inherit' })
fs.rmSync(destAsar)
fs.rmSync(`${destAsar}.unpacked`, { recursive: true })
await asar.createPackageFromStreams(destAsar, [...official.entries, ...built])

const headerHash = createHash('sha256')
  .update(asar.getRawHeader(destAsar).headerString)
  .digest('hex')
execFileSync('/usr/libexec/PlistBuddy', [
  '-c',
  `Set :ElectronAsarIntegrity:Resources/app.asar:hash ${headerHash}`,
  path.join(destApp, 'Contents/Info.plist')
])

const count = (entries, unpacked) =>
  entries.filter((entry) => entry.type === 'file' && entry.unpacked === unpacked).length
console.log(`[wecom-graft] official ${officialVersion} -> ${destApp}`)
console.log(
  `[wecom-graft] kept ${count(official.entries, false)} packed + ${count(official.entries, true)} unpacked official files (${official.prunedUnpackedFiles} pruned entries dropped)`
)
console.log(
  `[wecom-graft] replaced ${REPLACED_DIRS.join(', ')}: ${count(built, false)} packed + ${count(built, true)} unpacked built files`
)
console.log(
  `[wecom-graft] app.asar header sha256 ${headerHash}; the bundle is now unsigned-invalid, re-sign it`
)
