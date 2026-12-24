import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  type BackupSummary
} from '../../shared/backup-restore/backup-restore-contract'
import { SCHEMA_VERSION } from '../../shared/orca-profiles/constants'
import { PROFILE_STATE_DATABASE_SCHEMA_VERSION } from '../persistence/profile-state/database/profile-state-database-schema'
import { isSafeArchiveSegment, validateArchiveEntryPath } from './backup-archive-paths'
import { getBackupRestorePaths } from './backup-restore-paths'
import { exportBackup, inspectBackupArchive, prepareBackupRestore } from './backup-restore-service'
import { beginBackupRestoreOperation, getBackupRestoreStatus } from './backup-restore-state'
import {
  FIXED_NOW,
  PROFILE_ID,
  buildTestArchive,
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
describe('backup export', () => {
  it('writes a portable archive with snapshots, WAL data, stats, redaction and exclusions', async () => {
    const source = createEnv('export', { platform: 'linux' })
    const { writer } = populateSource(source)
    const backupPath = join(source.root, 'out', 'my-backup.orca-backup')
    try {
      const result = await exportBackup({ ...source.env, backupPath })

      expect(result.backupPath).toBe(backupPath)
      expect(result.summary).toMatchObject({
        backupPath,
        appVersion: '1.2.3',
        schemaVersion: SCHEMA_VERSION,
        profileStateSchemaVersion: PROFILE_STATE_DATABASE_SCHEMA_VERSION,
        sourcePlatform: 'linux',
        sourcePlatformLabel: 'Linux',
        sourceProfileId: PROFILE_ID,
        stats: {
          bots: 2,
          projects: 1,
          worktrees: 1,
          botItems: 3,
          chatSessions: 2,
          runs: 2
        }
      })
      expect(result.summary.redactedSecrets).toEqual([
        'settings.httpProxyUrl',
        'settings.opencodeGoApiKey',
        'settings.opencodeSessionCookie',
        'sshPtyConsumerRecoveries.ownerLease',
        'ui.browserKagiSessionLink'
      ])

      const entries = Object.keys(readZipEntries(backupPath))
      expect(entries).toContain('manifest.json')
      expect(entries).toContain('payload/data/orchestration.db')
      expect(entries).toContain('payload/data/agent-session-domain.db')
      expect(entries).toContain('payload/data/bot-items.sqlite')
      expect(entries).toContain('payload/data/bot-work.sqlite')
      expect(entries).toContain('payload/profile/orca-data.json')
      expect(entries).toContain('payload/profile/profile-state.db')
      expect(entries).toContain('payload/data/agent-session-attachments/shot.png')
      expect(entries).toContain('payload/data/bot-memory-history/day.md')
      expect(entries).toContain('payload/bots/bot-a/SOUL.md')
      expect(entries).toContain('payload/bots/bot-a/memory/notes.md')
      expect(entries).toContain('payload/bots/bot-a/avatar.png')

      for (const entry of entries) {
        expect(entry === 'manifest.json' || entry.startsWith('payload/')).toBe(true)
        expect(entry.includes('\\')).toBe(false)
      }
      const joined = entries.join('\n')
      for (const excluded of [
        'logs/',
        'Cache/',
        'Local Storage/',
        'Crashpad/',
        'orca-e2ee-keypair.json',
        'agent-session-authority.key',
        'orca-devices.json',
        'orca-secret-protection.json',
        'account-session.json.enc',
        '.profile-state-access',
        'SingletonLock',
        'daemon.pid',
        'lark/apps.enc',
        'payload.exe',
        'secrets.txt'
      ]) {
        expect(joined).not.toContain(excluded)
      }

      const manifest = readManifestFromZip(backupPath)
      expect(manifest.format).toBe(BACKUP_FORMAT)
      expect(manifest.excluded.credentials.join('\n')).toContain('orca-e2ee-keypair.json')
      expect(manifest.excluded.credentials.join('\n')).toContain('agent-session-authority.key')
      expect(manifest.excluded.runtime.join('\n')).toContain('logs and caches')

      const exportedLegacy = JSON.parse(
        Buffer.from(readZipEntries(backupPath)['payload/profile/orca-data.json']).toString('utf8')
      )
      expect(exportedLegacy.settings.opencodeSessionCookie).toBe('')
      expect(exportedLegacy.settings.httpProxyUrl).toBe('')
      expect(exportedLegacy.settings.opencodeGoApiKey).toBe('')
      expect(exportedLegacy.settings.theme).toBe('dark')
      expect(exportedLegacy.ui.browserKagiSessionLink).toBeNull()
      expect(exportedLegacy.ui.sidebarWidth).toBe(280)
      expect(exportedLegacy.sshPtyConsumerRecoveries[0].ownerLease).toBe('')
      expect(JSON.stringify(exportedLegacy)).not.toContain('secret')

      const snapshotPath = extractEntryToTemp(
        source.root,
        backupPath,
        'payload/data/orchestration.db',
        'snapshot-orchestration.db'
      )
      expect(queryRows(snapshotPath, 'runs')).toEqual(['run-wal', 'run-wal-2'])

      const status = getBackupRestoreStatus({ userDataPath: source.userDataPath })
      expect(status.busy).toBe(false)
      expect(status.lastExport).toMatchObject({
        backupPath,
        completedAt: FIXED_NOW,
        sizeBytes: result.sizeBytes,
        fileCount: result.summary.fileCount
      })
    } finally {
      writer.close()
    }
  })

  it('exports and inspects a minimal profile with missing optional files', async () => {
    const source = createEnv('minimal', { platform: 'win32' })
    writeLegacyData(source.userDataPath, PROFILE_ID, {
      settings: { theme: 'light' },
      bots: [{ id: 'only-bot' }],
      projects: [],
      worktreeMeta: []
    })
    const backupPath = join(source.root, 'minimal.orca-backup')

    const result = await exportBackup({ ...source.env, backupPath })

    expect(result.summary.fileCount).toBe(1)
    expect(result.summary.stats).toMatchObject({
      bots: 1,
      projects: 0,
      worktrees: 0,
      botItems: 0,
      chatSessions: 0,
      runs: 0
    })
    const inspected = await inspectBackupArchive({ backupPath })
    expect(inspected.summary).toEqual(result.summary)
    expect(readManifestFromZip(backupPath).files.map((file) => file.path)).toEqual([
      'payload/profile/orca-data.json'
    ])
  })

  it('rejects concurrent operations as busy', async () => {
    const source = createEnv('busy')
    const backupPath = join(source.root, 'busy.orca-backup')
    const release = beginBackupRestoreOperation('export')
    try {
      expect(getBackupRestoreStatus({ userDataPath: source.userDataPath }).busy).toBe(true)
      await expectBackupError(exportBackup({ ...source.env, backupPath }), 'busy')
      expect(existsSync(backupPath)).toBe(false)
    } finally {
      release()
    }
    expect(getBackupRestoreStatus({ userDataPath: source.userDataPath }).busy).toBe(false)
  })

  it('rejects a missing or non-file backup path', async () => {
    const source = createEnv('badpath')
    await expectBackupError(
      inspectBackupArchive({ backupPath: join(source.root, 'missing.orca-backup') }),
      'not-found'
    )
    await expectBackupError(inspectBackupArchive({ backupPath: '   ' }), 'invalid-backup-path')
    await expectBackupError(
      inspectBackupArchive({ backupPath: source.root }),
      'invalid-backup-path'
    )
  })
})

describe('backup archive validation', () => {
  function archivePathFor(label: string): {
    source: ReturnType<typeof createEnv>
    zipPath: string
  } {
    const source = createEnv(label)
    return { source, zipPath: join(source.root, 'case.orca-backup') }
  }

  it('rejects non-zip, truncated, missing-manifest and invalid-manifest archives', async () => {
    const { zipPath } = archivePathFor('invalid')
    writeFileSync(zipPath, 'plain text, not a zip')
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'not-a-zip')

    const validSource = createEnv('truncated')
    const validZip = join(validSource.root, 'valid.orca-backup')
    buildTestArchive(validZip, {
      'payload/profile/orca-data.json': '{"settings":{}}'
    })
    writeFileSync(zipPath, readFileSync(validZip).subarray(0, 4))
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'corrupt-archive')

    buildTestArchive(zipPath, {}, { extraEntries: { 'payload/profile/orca-data.json': '{}' } })
    expect(readManifestFromZip(zipPath).files).toEqual([])
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'manifest-mismatch')

    writeFileSync(zipPath, zipSync({ 'payload/profile/orca-data.json': strToU8('{}') }))
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'missing-manifest')

    buildTestArchive(zipPath, {}, { rawManifest: '{"format":"orca-backup"}' })
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'invalid-manifest')

    buildTestArchive(
      zipPath,
      {},
      {
        rawManifest: JSON.stringify({ ...readManifestFromZip(validZip), format: 'other' })
      }
    )
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'invalid-manifest')
  })

  it('rejects manifest mismatches, size mismatches and checksum mismatches', async () => {
    const { zipPath } = archivePathFor('mismatch')
    const content = '{"settings":{"theme":"dark"}}'

    buildTestArchive(
      zipPath,
      { 'payload/profile/orca-data.json': content },
      { fileOverrides: [{ sha256: '0'.repeat(64) }] }
    )
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'checksum-mismatch')

    buildTestArchive(
      zipPath,
      { 'payload/profile/orca-data.json': content },
      { fileOverrides: [{ size: 999_999 }] }
    )
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'size-mismatch')

    buildTestArchive(
      zipPath,
      {},
      {
        manifestOverrides: {
          files: [
            {
              path: 'payload/profile/orca-data.json',
              size: Buffer.byteLength(content),
              sha256: createHash('sha256').update(content).digest('hex'),
              kind: 'json'
            }
          ]
        }
      }
    )
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'manifest-mismatch')

    buildTestArchive(
      zipPath,
      {},
      {
        extraEntries: { 'payload/profile/orca-data.json': content }
      }
    )
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'manifest-mismatch')
  })

  it('rejects backups created by newer formats or schemas', async () => {
    const { zipPath } = archivePathFor('newer')
    buildTestArchive(
      zipPath,
      {},
      {
        manifestOverrides: { formatVersion: BACKUP_FORMAT_VERSION + 1 }
      }
    )
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'format-too-new')

    buildTestArchive(
      zipPath,
      {},
      {
        manifestOverrides: { schemaVersion: SCHEMA_VERSION + 1 }
      }
    )
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'schema-too-new')

    buildTestArchive(
      zipPath,
      {},
      {
        manifestOverrides: { profileStateSchemaVersion: PROFILE_STATE_DATABASE_SCHEMA_VERSION + 1 }
      }
    )
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'schema-too-new')
  })

  it('rejects disallowed entries and unsafe paths inside archives', async () => {
    const { zipPath } = archivePathFor('unsafe')
    buildTestArchive(
      zipPath,
      {},
      {
        extraEntries: { 'payload/logs/app.log': 'log' }
      }
    )
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'disallowed-entry')

    for (const unsafe of [
      'payload/../evil.txt',
      'payload\\data\\orchestration.db',
      '/payload/profile/orca-data.json',
      'payload/data/C:/evil.txt',
      'payload/profile/con.json',
      'payload/profile/trailing.'
    ]) {
      writeFileSync(zipPath, zipSync({ [unsafe]: strToU8('x') }))
      await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'unsafe-path')
    }

    buildTestArchive(
      zipPath,
      { 'payload/profile/orca-data.json': '{}' },
      { fileOverrides: [{ path: 'payload/../../escape.json' }] }
    )
    // The archive entry still has the safe name, so manifest path validation rejects it.
    await expectBackupError(inspectBackupArchive({ backupPath: zipPath }), 'unsafe-path')

    const { source } = archivePathFor('prepare-unsafe')
    writeFileSync(zipPath, zipSync({ 'payload/profile/con.json': strToU8('x') }))
    await expectBackupError(
      prepareBackupRestore({ ...source.env, backupPath: zipPath }),
      'unsafe-path'
    )
  })

  it('validates archive entry path segments for Windows and POSIX hazards', () => {
    for (const unsafe of [
      '',
      '/absolute/path',
      'payload\\windows\\path',
      'payload/../escape',
      'payload/./dot',
      'payload/data/C:/drive',
      'payload/data//double',
      'payload/data/name.',
      'payload/data/name ',
      'payload/data/con',
      'payload/data/NUL.txt',
      'payload/data/com1',
      'payload/data/lpt9.log',
      'payload/data/bad\u0000name',
      'payload/data/line\nbreak',
      'payload/data/colon:name'
    ]) {
      expect(() => validateArchiveEntryPath(unsafe)).toThrowError()
    }
    expect(validateArchiveEntryPath('payload/data/orchestration.db')).toEqual([
      'payload',
      'data',
      'orchestration.db'
    ])
    expect(isSafeArchiveSegment('safe-name_1.md')).toBe(true)
    expect(isSafeArchiveSegment('COM1')).toBe(false)
    expect(isSafeArchiveSegment('.hidden')).toBe(true)
  })

  it('aborts restore preparation for corrupt databases and invalid profile state', async () => {
    const dest = createEnv('corrupt-dest', { platform: 'win32' })
    populateDestination(dest)
    const zipPath = join(dest.root, 'corrupt.orca-backup')

    buildTestArchive(zipPath, {
      'payload/data/orchestration.db': 'this is not sqlite'
    })
    await expectBackupError(
      prepareBackupRestore({ ...dest.env, backupPath: zipPath }),
      'corrupt-database'
    )
    expect(existsSync(getBackupRestorePaths(dest.userDataPath).pendingFile)).toBe(false)
    expect(readdirSync(getBackupRestorePaths(dest.userDataPath).operationsRoot)).toEqual([])
    expect(queryRows(join(dest.userDataPath, 'orchestration.db'), 'runs')).toEqual(['run-current'])

    buildTestArchive(zipPath, {
      'payload/profile/profile-state.db': 'also not sqlite'
    })
    await expectBackupError(
      prepareBackupRestore({ ...dest.env, backupPath: zipPath }),
      'profile-state-invalid'
    )
    expect(existsSync(getBackupRestorePaths(dest.userDataPath).pendingFile)).toBe(false)
    expect(queryRows(join(dest.userDataPath, 'orchestration.db'), 'runs')).toEqual(['run-current'])
  })
})

describe('backup summaries', () => {
  it('keeps summary fields stable across repeated inspections', async () => {
    const source = createEnv('repeat')
    populateSource(source).writer.close()
    const backupPath = join(source.root, 'repeat.orca-backup')
    const exported = await exportBackup({ ...source.env, backupPath })
    const first: BackupSummary = (await inspectBackupArchive({ backupPath })).summary
    const second = (await inspectBackupArchive({ backupPath })).summary
    expect(first).toEqual(exported.summary)
    expect(second).toEqual(first)
  })
})
