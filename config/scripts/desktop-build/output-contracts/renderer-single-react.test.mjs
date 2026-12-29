import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findRendererReactCopies, verifyRendererSingleReact } from './renderer-single-react.mjs'

const tempRoots = []

function rendererFixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'orca-renderer-react-'))
  tempRoots.push(root)
  const assetsDir = join(root, 'out', 'renderer', 'assets')
  mkdirSync(assetsDir, { recursive: true })
  for (const [name, code] of Object.entries(files)) {
    writeFileSync(join(assetsDir, name), code)
  }
  return { root, assetsDir }
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

const REACT_HOOK_DISPATCHER =
  'var c={H:null,A:null,T:null,S:null};e.useMemo=function(e,t){return c.H.useMemo(e,t)};'

describe('renderer single React guard', () => {
  it('passes when the renderer contains one React runtime', () => {
    const { root, assetsDir } = rendererFixture({
      'shared-React.js': REACT_HOOK_DISPATCHER,
      'App.js': 'const x=document.createElement("div");console.log(x);'
    })

    expect(findRendererReactCopies(assetsDir).runtimeCount).toBe(1)
    expect(verifyRendererSingleReact(root)).toBe(0)
  })

  it('rejects a second React copy like the sidebar useMemo crash build', () => {
    const { root, assetsDir } = rendererFixture({
      'shared-React.js': REACT_HOOK_DISPATCHER,
      'App.js': `let M3e=n((e=>{var c={H:null,A:null,T:null,S:null};e.useMemo=function(e,t){return c.H.useMemo(e,t)}})),N3e=n(((e,t)=>{t.exports=M3e()}))();`
    })

    expect(findRendererReactCopies(assetsDir).runtimeFiles).toHaveLength(2)
    expect(verifyRendererSingleReact(root)).toBe(1)
  })

  it('fails closed when no React runtime marker is present', () => {
    const { root } = rendererFixture({ 'App.js': 'console.log("app");' })

    expect(verifyRendererSingleReact(root)).toBe(1)
  })
})
