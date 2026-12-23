import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile
} from '../../shared/orca-profiles/profile-state-storage-paths'
import SyncDatabase from '../sqlite/sync-database'
import { applyPendingBackupRestoreIfNeeded } from './backup-restore-apply'
import { getBackupRestorePaths } from './backup-restore-paths'
import { exportBackup, prepareBackupRestore } from './backup-restore-service'
import {
  getBackupRestoreStatus,
  readPendingMarker,
  writePendingMarker
} from './backup-restore-state'
import { hashProfileStatePayload } from './backup-sqlite'
import {
  FIXED_NOW,
  PROFILE_ID,
  cleanupTestRoots,
  createEnv,
  expectBackupError,
  extractEntryToTemp,
  populateDestination,
  populateSource,
  queryRows,
  readManifestFromZip,
  readZipEntries,
  writeLegacyData
} from './backup-restore-test-archive'

afterEach(cleanupTestRoots)
describe('backup restore', () => {
  it('backs up current data first, applies atomically, patches profile identity and preserves Linux paths', async () => {
    const source = createEnv('restore-source', { platform: 'linux' })
    const { writer } = populateSource(source)
    const backupPath = join(source.root, 'portable.orca-backup')
    try {
      await exportBackup({ ...source.env, backupPath })
    } finally {
      writer.close()
    }

    const dest = createEnv('restore-dest', { platform: 'win32' })
    populateDestination(dest)

    const prepared = await prepareBackupRestore({ ...dest.env, backupPath })
    expect(prepared.status).toBe('prepared')
    expect(prepared.restartRequired).toBe(true)
    expect(prepared.backupPath).toBe(backupPath)
    expect(existsSync(prepared.safetyBackupPath)).toBe(true)
    expect(existsSync(getBackupRestorePaths(dest.userDataPath).pendingFile)).toBe(true)

    // Nothing in the active data changes until the restart applies the prepared restore.
    expect(queryRows(join(dest.userDataPath, 'orchestration.db'), 'runs')).toEqual(['run-current'])
    const pendingStatus = getBackupRestoreStatus({ userDataPath: dest.userDataPath })
    expect(pendingStatus.pendingRestore).toMatchObject({
      backupPath,
      safetyBackupPath: prepared.safetyBackupPath
    })
    writeFileSync(join(dest.userDataPath, 'orchestration.db-wal'), 'stale after prepare')
    writeFileSync(join(dest.userDataPath, 'orchestration.db-shm'), 'stale after prepare')

    const safetyManifest = readManifestFromZip(prepared.safetyBackupPath)
    expect(safetyManifest.files.map((file) => file.path)).toContain(
      'payload/profile/orca-data.json'
    )
    const safetyLegacy = JSON.parse(
      Buffer.from(
        readZipEntries(prepared.safetyBackupPath)['payload/profile/orca-data.json']
      ).toString('utf8')
    )
    expect(safetyLegacy.settings.theme).toBe('light')
    const safetyDb = extractEntryToTemp(
      dest.root,
      prepared.safetyBackupPath,
      'payload/data/orchestration.db',
      'safety-orchestration.db'
    )
    expect(queryRows(safetyDb, 'runs')).toEqual(['run-current'])

    const outcome = applyPendingBackupRestoreIfNeeded({
      userDataPath: dest.userDataPath,
      botsRootPath: dest.botsRootPath,
      now: () => FIXED_NOW
    })
    expect(outcome).toMatchObject({
      status: 'applied',
      backupPath,
      safetyBackupPath: prepared.safetyBackupPath,
      signInRequired: true
    })

    expect(queryRows(join(dest.userDataPath, 'orchestration.db'), 'runs')).toEqual([
      'run-wal',
      'run-wal-2'
    ])
    expect(
      queryRows(join(dest.userDataPath, 'agent-session-domain.db'), 'agent_session_records')
    ).toEqual(['chat-1', 'chat-2'])
    expect(queryRows(join(dest.userDataPath, 'bot-items.sqlite'), 'items')).toEqual([
      'item-1',
      'item-2',
      'item-3'
    ])
    expect(
      readFileSync(join(dest.userDataPath, 'agent-session-attachments', 'shot.png'), 'utf8')
    ).toBe('png-bytes')

    const restoredLegacy = JSON.parse(
      readFileSync(getOrcaProfileDataFile('work', dest.userDataPath), 'utf8')
    )
    expect(restoredLegacy.settings.opencodeSessionCookie).toBe('')
    expect(restoredLegacy.sshPtyConsumerRecoveries[0].ownerLease).toBe('')
    expect(restoredLegacy.projects[0].path).toBe('/home/alice/projects/app')
    expect(restoredLegacy.worktreeMeta[0].path).toBe('/home/alice/projects/app')

    const restoredProfileDb = getOrcaProfileStateDatabaseFile('work', dest.userDataPath)
    const db = new SyncDatabase(restoredProfileDb, { readonly: true })
    try {
      const meta = db.prepare("SELECT value FROM profile_state_meta WHERE key = 'profile_id'").get()
      expect(meta?.value).toBe('work')
      const rows = db
        .prepare(
          'SELECT domain, payload, content_hash FROM profile_state_documents ORDER BY domain'
        )
        .all()
      for (const row of rows) {
        const payload = typeof row.payload === 'string' ? row.payload : ''
        expect(row.content_hash).toBe(hashProfileStatePayload(payload))
      }
      const settingsRow = rows.find((row) => row.domain === 'settings')
      const settingsPayload = typeof settingsRow?.payload === 'string' ? settingsRow.payload : '{}'
      expect(JSON.parse(settingsPayload).opencodeSessionCookie).toBe('')
    } finally {
      db.close()
    }

    expect(existsSync(`${restoredProfileDb}-wal`)).toBe(false)
    expect(existsSync(`${restoredProfileDb}-shm`)).toBe(false)
    expect(existsSync(`${restoredProfileDb}.pre-migration.db`)).toBe(false)
    expect(existsSync(`${dest.userDataPath}/orchestration.db-wal`)).toBe(false)
    expect(existsSync(`${dest.userDataPath}/orchestration.db-shm`)).toBe(false)
    expect(existsSync(`${getOrcaProfileDataFile('work', dest.userDataPath)}.bak.1`)).toBe(false)

    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'SOUL.md'), 'utf8')).toBe('backup soul')
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'memory', 'notes.md'), 'utf8')).toBe(
      'backup note'
    )
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'notes.txt'), 'utf8')).toBe(
      'keep this local file'
    )
    expect(existsSync(join(dest.botsRootPath, 'bot-a', 'memory', 'old.md'))).toBe(false)

    const finalStatus = getBackupRestoreStatus({ userDataPath: dest.userDataPath })
    expect(finalStatus.pendingRestore).toBeUndefined()
    expect(finalStatus.lastRestore).toMatchObject({
      status: 'applied',
      backupPath,
      safetyBackupPath: prepared.safetyBackupPath,
      signInRequired: true
    })
    expect(
      applyPendingBackupRestoreIfNeeded({
        userDataPath: dest.userDataPath,
        botsRootPath: dest.botsRootPath
      })
    ).toBeNull()
  })

  it('rejects a second restore while a prepared restore is pending', async () => {
    const source = createEnv('pending-source')
    writeLegacyData(source.userDataPath, PROFILE_ID, {
      bots: [],
      projects: [],
      worktreeMeta: []
    })
    const backupPath = join(source.root, 'pending.orca-backup')
    await exportBackup({ ...source.env, backupPath })

    const dest = createEnv('pending-dest')
    const first = await prepareBackupRestore({ ...dest.env, backupPath })
    expect(first.status).toBe('prepared')
    await expectBackupError(
      prepareBackupRestore({ ...dest.env, backupPath }),
      'restore-already-pending'
    )
    const outcome = applyPendingBackupRestoreIfNeeded({
      userDataPath: dest.userDataPath,
      botsRootPath: dest.botsRootPath
    })
    expect(outcome?.status).toBe('applied')
  })

  it('restores a backup with no optional files into an empty destination', async () => {
    const source = createEnv('sparse-source')
    writeLegacyData(source.userDataPath, PROFILE_ID, {
      settings: { theme: 'dark' },
      bots: [],
      projects: [],
      worktreeMeta: []
    })
    const backupPath = join(source.root, 'sparse.orca-backup')
    await exportBackup({ ...source.env, backupPath })

    const dest = createEnv('sparse-dest')
    await prepareBackupRestore({ ...dest.env, backupPath })
    const outcome = applyPendingBackupRestoreIfNeeded({
      userDataPath: dest.userDataPath,
      botsRootPath: dest.botsRootPath
    })

    expect(outcome?.status).toBe('applied')
    const restored = JSON.parse(
      readFileSync(getOrcaProfileDataFile(PROFILE_ID, dest.userDataPath), 'utf8')
    )
    expect(restored.settings.theme).toBe('dark')
    expect(
      getBackupRestoreStatus({ userDataPath: dest.userDataPath }).pendingRestore
    ).toBeUndefined()
  })

  it('keeps previous data intact when the pre-restore safety backup cannot be written', async () => {
    const source = createEnv('safety-source')
    writeLegacyData(source.userDataPath, PROFILE_ID, {
      settings: { theme: 'dark' },
      bots: [],
      projects: [],
      worktreeMeta: []
    })
    const backupPath = join(source.root, 'safety.orca-backup')
    await exportBackup({ ...source.env, backupPath })

    const dest = createEnv('safety-dest')
    populateDestination(dest)
    const paths = getBackupRestorePaths(dest.userDataPath)
    mkdirSync(paths.root, { recursive: true })
    writeFileSync(paths.preRestoreBackupsRoot, 'blocked')

    await expectBackupError(
      prepareBackupRestore({ ...dest.env, backupPath }),
      'safety-backup-failed'
    )
    expect(existsSync(paths.pendingFile)).toBe(false)
    expect(readdirSync(paths.operationsRoot)).toEqual([])
    expect(queryRows(join(dest.userDataPath, 'orchestration.db'), 'runs')).toEqual(['run-current'])
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'SOUL.md'), 'utf8')).toBe('current soul')
  })

  it('rolls back every replaced file when the commit fails', async () => {
    const source = createEnv('rollback-source')
    const { writer } = populateSource(source)
    const backupPath = join(source.root, 'rollback.orca-backup')
    try {
      await exportBackup({ ...source.env, backupPath })
    } finally {
      writer.close()
    }

    const dest = createEnv('rollback-dest')
    populateDestination(dest)
    const prepared = await prepareBackupRestore({ ...dest.env, backupPath })
    writeFileSync(join(dest.userDataPath, 'orchestration.db-wal'), 'stale after prepare')
    writeFileSync(join(dest.userDataPath, 'orchestration.db-shm'), 'stale after prepare')

    const outcome = applyPendingBackupRestoreIfNeeded({
      userDataPath: dest.userDataPath,
      botsRootPath: dest.botsRootPath,
      beforeCommit: () => {
        throw new Error('injected commit failure')
      }
    })

    expect(outcome).toMatchObject({ status: 'rolled-back' })
    expect(outcome && 'error' in outcome ? outcome.error : '').toContain('injected commit failure')
    expect(queryRows(join(dest.userDataPath, 'orchestration.db'), 'runs')).toEqual(['run-current'])
    expect(existsSync(`${dest.userDataPath}/orchestration.db-wal`)).toBe(true)
    expect(existsSync(`${dest.userDataPath}/orchestration.db-shm`)).toBe(true)
    const legacy = JSON.parse(
      readFileSync(getOrcaProfileDataFile('work', dest.userDataPath), 'utf8')
    )
    expect(legacy.settings.theme).toBe('light')
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'SOUL.md'), 'utf8')).toBe('current soul')
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'memory', 'old.md'), 'utf8')).toBe(
      'current note'
    )
    expect(existsSync(`${getOrcaProfileDataFile('work', dest.userDataPath)}.bak.1`)).toBe(true)

    const paths = getBackupRestorePaths(dest.userDataPath)
    expect(existsSync(paths.pendingFile)).toBe(false)
    const status = getBackupRestoreStatus({ userDataPath: dest.userDataPath })
    expect(status.lastRestore).toMatchObject({
      status: 'rolled-back',
      backupPath,
      safetyBackupPath: prepared.safetyBackupPath
    })
  })

  it('rolls back partially applied moves after an interrupted apply', async () => {
    const source = createEnv('interrupt-source')
    writeLegacyData(source.userDataPath, PROFILE_ID, {
      settings: { theme: 'dark' },
      bots: [],
      projects: [],
      worktreeMeta: []
    })
    const backupPath = join(source.root, 'interrupt.orca-backup')
    await exportBackup({ ...source.env, backupPath })

    const dest = createEnv('interrupt-dest')
    populateDestination(dest)
    await prepareBackupRestore({ ...dest.env, backupPath })
    const paths = getBackupRestorePaths(dest.userDataPath)
    const marker = readPendingMarker(paths)
    expect(marker?.phase).toBe('prepared')
    if (!marker) {
      throw new Error('expected pending restore marker')
    }

    const operationDir = join(paths.operationsRoot, marker.operationId)
    const rollbackDir = join(operationDir, 'rollback')
    mkdirSync(rollbackDir, { recursive: true })
    const target = join(dest.userDataPath, 'orchestration.db')
    const rollbackPath = join(rollbackDir, '00000-orchestration.db')
    renameSync(target, rollbackPath)
    writeFileSync(
      join(operationDir, 'rollback-journal.json'),
      JSON.stringify({
        schemaVersion: 1,
        operationId: marker.operationId,
        ops: [{ kind: 'move-out', target, rollbackPath }]
      })
    )
    writePendingMarker(paths, { ...marker, phase: 'applying' })

    const outcome = applyPendingBackupRestoreIfNeeded({
      userDataPath: dest.userDataPath,
      botsRootPath: dest.botsRootPath
    })

    expect(outcome).toMatchObject({ status: 'rolled-back' })
    expect(outcome && 'error' in outcome ? outcome.error : '').toContain('interrupted')
    expect(queryRows(target, 'runs')).toEqual(['run-current'])
    expect(existsSync(paths.pendingFile)).toBe(false)
    expect(existsSync(operationDir)).toBe(false)
    const status = getBackupRestoreStatus({ userDataPath: dest.userDataPath })
    expect(status.lastRestore?.status).toBe('rolled-back')
  })
})
