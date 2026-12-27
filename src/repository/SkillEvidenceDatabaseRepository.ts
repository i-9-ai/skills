// SPDX-License-Identifier: Apache-2.0
import { DatabaseSync } from 'node:sqlite';
import { closeSync, constants, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { PluginDataRepository } from './PluginDataRepository.ts';
import { dirname, isAbsolute } from 'node:path';
import { SkillReadMigration } from '../migration/SkillReadMigration.ts';

/** One dedicated evidence connection; never copies, resets or replaces its file. */
export class SkillEvidenceDatabaseRepository {
    readonly database: DatabaseSync;
    private closed = false;

    static openPanelSnapshot(filename: string, collections: string[], state: string) {
        const roots = lstatSync(state, { throwIfNoEntry: false })
            ? [...collections, state]
            : collections;
        new PluginDataRepository().verifyDatabase(filename, roots);
        // SQLite can create shared-memory sidecars even for a read-only WAL connection.
        if (lstatSync(`${filename}-wal`, { throwIfNoEntry: false }))
            throw new Error('Select a rollback-journal SQLite database without a WAL sidecar.');
        const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
            const versions = Buffer.alloc(2);
            if (readSync(fd, versions, 0, 2, 18) !== 2 || versions[0] !== 1 || versions[1] !== 1)
                throw new Error('Select a rollback-journal SQLite database.');
        } finally {
            closeSync(fd);
        }
        return new SkillEvidenceDatabaseRepository(filename, { readOnly: true });
    }

    constructor(filename: string, { readOnly = false } = {}) {
        if (!isAbsolute(filename)) throw new Error('Database path must be absolute');
        if (realpathSync(dirname(filename)) !== dirname(filename))
            throw new Error('Database parent must be canonical');
        if (!readOnly) {
            try {
                closeSync(
                    openSync(
                        filename,
                        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
                        0o600,
                    ),
                );
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            }
        }
        const info = lstatSync(filename);
        if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
            throw new Error('Expected regular database file');
        this.database = new DatabaseSync(filename, { readOnly });
        try {
            this.database.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
            const migration = new SkillReadMigration();
            if (readOnly) migration.verifySkillReads(this.database);
            else migration.migrateSkillReads(this.database);
        } catch (error) {
            this.close();
            throw error;
        }
    }

    transaction<T>(operation: () => T): T {
        this.database.exec('BEGIN IMMEDIATE');
        try {
            const value = operation();
            this.database.exec('COMMIT');
            return value;
        } catch (error) {
            this.database.exec('ROLLBACK');
            throw error;
        }
    }

    snapshot<T>(operation: () => T): T {
        this.database.exec('BEGIN');
        try {
            const value = operation();
            this.database.exec('COMMIT');
            return value;
        } catch (error) {
            this.database.exec('ROLLBACK');
            throw error;
        }
    }

    close(): void {
        if (!this.closed) {
            this.closed = true;
            this.database.close();
        }
    }
}
