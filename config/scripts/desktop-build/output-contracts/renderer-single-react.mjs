import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { RENDERER_BUILD_DIR } from './renderer-boot-graph.mjs'

// A second React runtime carries its own shared internals; its dispatcher stays null because react-dom updates only the first copy.
const REACT_RUNTIME_MARKER =
  /H\s*:\s*null\s*,\s*A\s*:\s*null\s*,\s*T\s*:\s*null\s*,\s*S\s*:\s*null/g
const REACT_HOOK_MODULE = /\.useMemo\s*=\s*function\s*\(/g

function collectJavaScriptFiles(dir) {
  if (!fs.existsSync(dir)) {
    return []
  }
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectJavaScriptFiles(fullPath))
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(fullPath)
    }
  }
  return files
}

function countMatches(code, pattern) {
  return code.match(pattern)?.length ?? 0
}

export function findRendererReactCopies(assetsDir) {
  const runtimeFiles = []
  const hookModuleFiles = []
  for (const file of collectJavaScriptFiles(assetsDir)) {
    const code = fs.readFileSync(file, 'utf8')
    const runtimeMarkers = countMatches(code, REACT_RUNTIME_MARKER)
    if (runtimeMarkers > 0) {
      runtimeFiles.push({ file, markers: runtimeMarkers })
    }
    const hookModules = countMatches(code, REACT_HOOK_MODULE)
    if (hookModules > 0) {
      hookModuleFiles.push({ file, modules: hookModules })
    }
  }
  return {
    runtimeFiles,
    hookModuleFiles,
    runtimeCount: runtimeFiles.reduce((total, entry) => total + entry.markers, 0),
    hookModuleCount: hookModuleFiles.reduce((total, entry) => total + entry.modules, 0)
  }
}

export function verifyRendererSingleReact(root = process.cwd()) {
  const assetsDir = path.join(root, RENDERER_BUILD_DIR, 'assets')
  const { runtimeFiles, hookModuleFiles, runtimeCount, hookModuleCount } =
    findRendererReactCopies(assetsDir)
  console.log(
    `Renderer React copies: ${runtimeCount} runtime marker(s), ${hookModuleCount} hook module(s).`
  )
  const problems = []
  if (runtimeCount === 0) {
    problems.push('No React runtime marker found; the single-React check cannot verify this build.')
  } else if (runtimeCount > 1) {
    problems.push(
      `Duplicate React runtime copies in renderer output (${runtimeCount} markers); hooks on a second copy throw "Cannot read properties of null (reading 'useMemo')".`
    )
    for (const entry of runtimeFiles) {
      problems.push(`  ${path.relative(root, entry.file)} (${entry.markers})`)
    }
    problems.push('Keep one React through resolve.dedupe in electron.vite.config.ts.')
  }
  if (hookModuleCount > 1) {
    problems.push(
      `Multiple React hook modules in renderer output (${hookModuleCount}); react and react-dom must share one copy.`
    )
    for (const entry of hookModuleFiles) {
      problems.push(`  ${path.relative(root, entry.file)} (${entry.modules})`)
    }
  }
  if (problems.length === 0) {
    return 0
  }
  for (const problem of problems) {
    console.error(problem)
  }
  return 1
}
