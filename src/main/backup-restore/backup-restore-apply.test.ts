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
  writeLegacyData,
  writeProfileStateDatabase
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
      'run-current',
      'run-wal',
      'run-wal-2'
    ])
    expect(
      queryRows(join(dest.userDataPath, 'agent-session-domain.db'), 'agent_session_records')
    ).toEqual(['chat-1', 'chat-2', 'current-chat'])
    expect(queryRows(join(dest.userDataPath, 'bot-items.sqlite'), 'items')).toEqual([
      'item-1',
      'item-2',
      'item-3'
    ])
    expect(
      readFileSync(join(dest.userDataPath, 'agent-session-attachments', 'shot.png'), 'utf8')
    ).toBe('png-bytes')

    // Local legacy JSON stays untouched while the authoritative profile-state database merges.
    const restoredLegacy = JSON.parse(
      readFileSync(getOrcaProfileDataFile('work', dest.userDataPath), 'utf8')
    )
    expect(restoredLegacy.settings.theme).toBe('light')
    expect(restoredLegacy.bots).toEqual([{ id: 'current-bot' }])

    const restoredProfileDb = getOrcaProfileStateDatabaseFile('work', dest.userDataPath)
    expect(existsSync(`${restoredProfileDb}-wal`)).toBe(false)
    expect(existsSync(`${restoredProfileDb}-shm`)).toBe(false)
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
      const payloadByDomain = new Map(
        rows.map((row) => [row.domain, JSON.parse(String(row.payload))])
      )
      expect(payloadByDomain.get('settings')).toEqual({ theme: 'light', fontSize: 14 })
      expect(payloadByDomain.get('bots')).toEqual([
        { id: 'current-bot' },
        { id: 'bot-1' },
        { id: 'bot-2' }
      ])
      expect(payloadByDomain.get('projects')).toEqual([
        { id: 'p1', path: '/home/alice/projects/app' }
      ])
      expect(JSON.stringify(payloadByDomain.get('settings'))).not.toContain('cookie')
      expect(JSON.stringify(payloadByDomain.get('sshPtyConsumerRecoveries'))).not.toContain(
        'ownerLease'
      )
    } finally {
      db.close()
    }

    // Local auxiliary backups are preserved instead of being moved out and deleted.
    expect(existsSync(`${restoredProfileDb}.pre-migration.db`)).toBe(true)
    expect(existsSync(`${dest.userDataPath}/orchestration.db-wal`)).toBe(false)
    expect(existsSync(`${dest.userDataPath}/orchestration.db-shm`)).toBe(false)
    expect(existsSync(`${getOrcaProfileDataFile('work', dest.userDataPath)}.bak.1`)).toBe(true)

    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'SOUL.md'), 'utf8')).toBe('current soul')
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'memory', 'notes.md'), 'utf8')).toBe(
      'backup note'
    )
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'notes.txt'), 'utf8')).toBe(
      'keep this local file'
    )
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'memory', 'old.md'), 'utf8')).toBe(
      'current note'
    )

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
    expect(existsSync(join(dest.userDataPath, 'agent-session-attachments', 'shot.png'))).toBe(false)
    expect(existsSync(join(dest.botsRootPath, 'bot-a', 'bot.json'))).toBe(false)
    expect(existsSync(join(dest.botsRootPath, 'bot-a', 'memory', 'notes.md'))).toBe(false)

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

  it('merges newer rows and domains, fills missing data and keeps local credentials', async () => {
    const backupApiKey = ['backup', 'go', 'key'].join('-')
    const localApiKey = ['local', 'go', 'key'].join('-')
    const source = createEnv('merge-source', { platform: 'linux' })
    const sourceDocs = {
      settings: {
        theme: 'dark',
        fontSize: 15,
        fromBackup: true,
        opencodeSessionCookie: 'backup-cookie',
        opencodeGoApiKey: backupApiKey
      },
      ui: { density: 'compact', fontScale: 1.2, browserKagiSessionLink: 'https://kagi.test/s' },
      bots: [
        { id: 'both-newer', name: 'backup-older', updatedAt: 1000 },
        { id: 'both-older', name: 'backup-newer', updatedAt: 3000 },
        { id: 'backup-only', name: 'added', updatedAt: 4000 }
      ],
      projects: [{ id: 'p-backup', path: '/home/linux/app' }],
      worktreeMeta: {
        w1: { path: '/backup/w1', lastActivityAt: 1000 },
        w2: { path: '/backup/w2', lastActivityAt: 5000 },
        w3: { path: '/backup/w3', lastActivityAt: 4000 }
      }
    }
    writeLegacyData(source.userDataPath, PROFILE_ID, sourceDocs)
    writeProfileStateDatabase(source.userDataPath, PROFILE_ID, sourceDocs)
    const sourceDb = new SyncDatabase(join(source.userDataPath, 'orchestration.db'))
    sourceDb.exec(`CREATE TABLE notes (id TEXT PRIMARY KEY NOT NULL, body TEXT, updated_at INTEGER);
      CREATE TABLE audit (kind TEXT, value TEXT);
      CREATE TABLE empty_local (id TEXT PRIMARY KEY NOT NULL, value TEXT);
      CREATE TABLE backup_only_table (id TEXT PRIMARY KEY NOT NULL, label TEXT);`)
    sourceDb
      .prepare('INSERT INTO notes (id, body, updated_at) VALUES (?, ?, ?)')
      .run('shared-newer', 'backup-older', 1000)
    sourceDb
      .prepare('INSERT INTO notes (id, body, updated_at) VALUES (?, ?, ?)')
      .run('shared-older', 'backup-newer', 3000)
    sourceDb
      .prepare('INSERT INTO notes (id, body, updated_at) VALUES (?, ?, ?)')
      .run('backup-only', 'backup-note', 2000)
    sourceDb.prepare('INSERT INTO audit (kind, value) VALUES (?, ?)').run('backup-audit', 'x')
    sourceDb.prepare('INSERT INTO empty_local (id, value) VALUES (?, ?)').run('from-backup', 'v')
    sourceDb
      .prepare('INSERT INTO backup_only_table (id, label) VALUES (?, ?)')
      .run('row-1', 'backup-table')
    sourceDb.close()
    mkdirSync(join(source.userDataPath, 'agent-session-attachments'), { recursive: true })
    writeFileSync(
      join(source.userDataPath, 'agent-session-attachments', 'shared.png'),
      'backup-shared'
    )
    writeFileSync(
      join(source.userDataPath, 'agent-session-attachments', 'from-backup.png'),
      'backup-new'
    )
    mkdirSync(join(source.botsRootPath, 'bot-a', 'memory'), { recursive: true })
    writeFileSync(join(source.botsRootPath, 'bot-a', 'SOUL.md'), 'backup soul')
    writeFileSync(join(source.botsRootPath, 'bot-a', 'memory', 'shared.md'), 'backup memory')
    writeFileSync(join(source.botsRootPath, 'bot-a', 'memory', 'new.md'), 'backup new memory')
    mkdirSync(join(source.botsRootPath, 'bot-b'), { recursive: true })
    writeFileSync(join(source.botsRootPath, 'bot-b', 'SOUL.md'), 'backup bot b')
    const backupPath = join(source.root, 'merge.orca-backup')
    await exportBackup({ ...source.env, backupPath })

    const dest = createEnv('merge-dest', { platform: 'win32' })
    const destDocs = {
      settings: {
        theme: 'light',
        localOnly: true,
        opencodeSessionCookie: 'local-cookie',
        opencodeGoApiKey: localApiKey
      },
      ui: { density: 'comfortable' },
      bots: [
        { id: 'both-newer', name: 'local-newer', updatedAt: 3000 },
        { id: 'both-older', name: 'local-older', updatedAt: 1000 },
        { id: 'local-only', name: 'local-only', updatedAt: 2000 }
      ],
      projects: [],
      worktreeMeta: {
        w1: { path: '/local/w1', lastActivityAt: 3000 },
        w2: { path: '/local/w2', lastActivityAt: 1000 }
      }
    }
    writeLegacyData(dest.userDataPath, PROFILE_ID, destDocs)
    writeProfileStateDatabase(dest.userDataPath, PROFILE_ID, destDocs)
    const destDb = new SyncDatabase(join(dest.userDataPath, 'orchestration.db'))
    destDb.exec(`CREATE TABLE notes (id TEXT PRIMARY KEY NOT NULL, body TEXT, updated_at INTEGER);
      CREATE TABLE audit (kind TEXT, value TEXT);
      CREATE TABLE empty_local (id TEXT PRIMARY KEY NOT NULL, value TEXT);`)
    destDb
      .prepare('INSERT INTO notes (id, body, updated_at) VALUES (?, ?, ?)')
      .run('shared-newer', 'local-newer', 3000)
    destDb
      .prepare('INSERT INTO notes (id, body, updated_at) VALUES (?, ?, ?)')
      .run('shared-older', 'local-older', 1000)
    destDb
      .prepare('INSERT INTO notes (id, body, updated_at) VALUES (?, ?, ?)')
      .run('local-only', 'local-note', 2000)
    destDb.prepare('INSERT INTO audit (kind, value) VALUES (?, ?)').run('local-audit', 'y')
    destDb.close()
    mkdirSync(join(dest.userDataPath, 'agent-session-attachments'), { recursive: true })
    writeFileSync(
      join(dest.userDataPath, 'agent-session-attachments', 'shared.png'),
      'local-shared'
    )
    mkdirSync(join(dest.botsRootPath, 'bot-a', 'memory'), { recursive: true })
    writeFileSync(join(dest.botsRootPath, 'bot-a', 'SOUL.md'), 'local soul')
    writeFileSync(join(dest.botsRootPath, 'bot-a', 'memory', 'shared.md'), 'local memory')

    const prepared = await prepareBackupRestore({ ...dest.env, backupPath })
    expect(existsSync(prepared.safetyBackupPath)).toBe(true)
    const outcome = applyPendingBackupRestoreIfNeeded({
      userDataPath: dest.userDataPath,
      botsRootPath: dest.botsRootPath
    })
    expect(outcome).toMatchObject({
      status: 'applied',
      safetyBackupPath: prepared.safetyBackupPath
    })

    const mergedDb = new SyncDatabase(join(dest.userDataPath, 'orchestration.db'), {
      readonly: true
    })
    try {
      const notes = mergedDb
        .prepare('SELECT id, body, updated_at FROM notes ORDER BY id')
        .all()
        .map((row) => ({ ...row }))
      expect(notes).toEqual([
        { id: 'backup-only', body: 'backup-note', updated_at: 2000 },
        { id: 'local-only', body: 'local-note', updated_at: 2000 },
        { id: 'shared-newer', body: 'local-newer', updated_at: 3000 },
        { id: 'shared-older', body: 'backup-newer', updated_at: 3000 }
      ])
      expect(
        mergedDb
          .prepare('SELECT kind FROM audit')
          .all()
          .map((row) => row.kind)
      ).toEqual(['local-audit'])
      expect(
        mergedDb
          .prepare('SELECT id FROM empty_local')
          .all()
          .map((row) => row.id)
      ).toEqual(['from-backup'])
      expect(
        mergedDb
          .prepare('SELECT label FROM backup_only_table')
          .all()
          .map((row) => row.label)
      ).toEqual(['backup-table'])
    } finally {
      mergedDb.close()
    }

    const profileDb = new SyncDatabase(
      getOrcaProfileStateDatabaseFile(PROFILE_ID, dest.userDataPath),
      { readonly: true }
    )
    let mergedDomains: Record<string, unknown> = {}
    try {
      const rows = profileDb.prepare('SELECT domain, payload FROM profile_state_documents').all()
      mergedDomains = Object.fromEntries(
        rows.map((row) => [String(row.domain), JSON.parse(String(row.payload))])
      )
    } finally {
      profileDb.close()
    }
    expect(mergedDomains.settings).toEqual({
      theme: 'light',
      localOnly: true,
      opencodeSessionCookie: 'local-cookie',
      opencodeGoApiKey: localApiKey,
      fontSize: 15,
      fromBackup: true
    })
    expect(mergedDomains.ui).toEqual({ density: 'comfortable', fontScale: 1.2 })
    expect(mergedDomains.bots).toEqual([
      { id: 'both-newer', name: 'local-newer', updatedAt: 3000 },
      { id: 'both-older', name: 'backup-newer', updatedAt: 3000 },
      { id: 'local-only', name: 'local-only', updatedAt: 2000 },
      { id: 'backup-only', name: 'added', updatedAt: 4000 }
    ])
    expect(mergedDomains.projects).toEqual([{ id: 'p-backup', path: '/home/linux/app' }])
    expect(mergedDomains.worktreeMeta).toEqual({
      w1: { path: '/local/w1', lastActivityAt: 3000 },
      w2: { path: '/backup/w2', lastActivityAt: 5000 },
      w3: { path: '/backup/w3', lastActivityAt: 4000 }
    })
    expect(JSON.stringify(mergedDomains)).not.toContain('backup-cookie')
    expect(JSON.stringify(mergedDomains)).not.toContain(backupApiKey)

    expect(
      readFileSync(join(dest.userDataPath, 'agent-session-attachments', 'shared.png'), 'utf8')
    ).toBe('local-shared')
    expect(
      readFileSync(join(dest.userDataPath, 'agent-session-attachments', 'from-backup.png'), 'utf8')
    ).toBe('backup-new')
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'SOUL.md'), 'utf8')).toBe('local soul')
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'memory', 'shared.md'), 'utf8')).toBe(
      'local memory'
    )
    expect(readFileSync(join(dest.botsRootPath, 'bot-a', 'memory', 'new.md'), 'utf8')).toBe(
      'backup new memory'
    )
    expect(readFileSync(join(dest.botsRootPath, 'bot-b', 'SOUL.md'), 'utf8')).toBe('backup bot b')
  })

  it('merges an imported profile-state database into a local legacy JSON profile', async () => {
    const source = createEnv('legacy-source', { platform: 'linux' })
    const sourceDocs = {
      settings: { theme: 'dark', fontSize: 14 },
      bots: [{ id: 'backup-bot' }],
      projects: [{ id: 'p1', path: '/home/linux/app' }],
      worktreeMeta: { w1: { path: '/linux/w1' } }
    }
    writeLegacyData(source.userDataPath, PROFILE_ID, sourceDocs)
    writeProfileStateDatabase(source.userDataPath, PROFILE_ID, sourceDocs)
    const backupPath = join(source.root, 'legacy-target.orca-backup')
    await exportBackup({ ...source.env, backupPath })

    const dest = createEnv('legacy-dest', { platform: 'win32' })
    writeLegacyData(dest.userDataPath, PROFILE_ID, {
      settings: { theme: 'light' },
      bots: [{ id: 'local-bot' }],
      projects: [],
      worktreeMeta: { w2: { path: '/local/w2' } }
    })
    writeFileSync(join(dest.userDataPath, 'orca-data.json.bak.1'), '{"keep":true}')

    const prepared = await prepareBackupRestore({ ...dest.env, backupPath })
    expect(existsSync(prepared.safetyBackupPath)).toBe(true)
    const outcome = applyPendingBackupRestoreIfNeeded({
      userDataPath: dest.userDataPath,
      botsRootPath: dest.botsRootPath
    })
    expect(outcome?.status).toBe('applied')

    expect(existsSync(getOrcaProfileStateDatabaseFile(PROFILE_ID, dest.userDataPath))).toBe(false)
    const mergedLegacy = JSON.parse(
      readFileSync(getOrcaProfileDataFile(PROFILE_ID, dest.userDataPath), 'utf8')
    )
    expect(mergedLegacy).toEqual({
      settings: { theme: 'light', fontSize: 14 },
      bots: [{ id: 'local-bot' }, { id: 'backup-bot' }],
      projects: [{ id: 'p1', path: '/home/linux/app' }],
      worktreeMeta: { w2: { path: '/local/w2' }, w1: { path: '/linux/w1' } }
    })
    expect(existsSync(join(dest.userDataPath, 'orca-data.json.bak.1'))).toBe(true)
  })
})
