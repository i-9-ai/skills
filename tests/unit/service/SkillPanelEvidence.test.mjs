// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { SkillPanelConfiguration } from '../../../src/config/SkillPanelConfiguration.ts';
import { SkillEvidenceDatabaseRepository } from '../../../src/repository/SkillEvidenceDatabaseRepository.ts';
import { SkillQualityRepository } from '../../../src/repository/SkillQualityRepository.ts';
import { SkillReadRepository } from '../../../src/repository/SkillReadRepository.ts';
import { SkillPanelService } from '../../../src/service/SkillPanelService.ts';
import { skillPanelFixture } from '../fixture/SkillPanelFixture.mjs';
import { assertion, behavioral, query } from '../fixture/SkillQualityFixture.mjs';

function fixture(t) {
    const f = skillPanelFixture(t);
    const database = join(f.root, 'evidence.db');
    const global = join(f.root, 'global');
    fs.cpSync(f.skill, join(global, 'example-skill'), { recursive: true });
    const create = (path) =>
        new SkillPanelService(
            new SkillPanelConfiguration(f.collection, f.state, global, false, path),
        );
    const panel = create(database);
    const current = f.inspect();
    const input = { ...query, skill: 'example-skill', base_sha256: current.package_sha256 };
    return { ...f, database, global, create, panel, current, input };
}

test('History is disconnected by default and can never select a file through the tool', (t) => {
    const f = fixture(t);
    assert.equal(f.service.open({}).evidence_enabled, undefined);
    assert.throws(() => f.service.evidence(f.input), { code: 'unknown_tool' });
    for (const path of [
        'relative.db',
        join(f.skill, 'embedded.db'),
        join(f.state, 'private.db'),
        join(f.global, 'embedded.db'),
    ])
        assert.throws(() => f.create(path));
    assert.equal(f.panel.open({}).evidence_enabled, true);
    assert.equal(f.panel.inspect({ skill: f.input.skill }).package_sha256, f.input.base_sha256);
    for (const invalid of [
        { database: f.database },
        { collection: '../other' },
        { until: query.from },
        { from: '2020-01-01T00:00:00.000Z' },
    ])
        assert.throws(() => f.panel.evidence({ ...f.input, ...invalid }), {
            code: 'invalid_input',
        });
    assert.throws(() => f.panel.evidence(f.input), { code: 'storage_unavailable' });
    assert.equal(fs.existsSync(f.database), false);
    assert.equal(fs.existsSync(f.state), false);
});

test('one snapshot isolates period, labels, content and assurance without exposing identifiers', (t) => {
    const f = fixture(t);
    const reads = new SkillReadRepository(f.database);
    const digest = f.current.content_sha256;
    assert.notEqual(digest, f.current.package_sha256);
    try {
        let id = 0;
        for (const overrides of [
            {},
            { revision: digest },
            { revision: 'legacy', session: 'private-second' },
            { occurred_at: query.until },
            { skill: 'other' },
            { collection: 'other' },
        ]) {
            reads.record({
                event_id: 'synthetic-' + ++id,
                collection: query.collection,
                skill: f.input.skill,
                occurred_at: query.from,
                session: 'private-first',
                revision: 'unknown',
                ...overrides,
            });
        }
    } finally {
        reads.close();
    }
    const connection = new SkillEvidenceDatabaseRepository(f.database);
    try {
        const quality = new SkillQualityRepository(connection);
        quality.record(assertion());
        for (const item of [assertion(), behavioral()]) {
            item.payload.source.package_sha256 = digest;
            quality.record(item);
        }
    } finally {
        connection.close();
    }
    const original = fs.readFileSync(f.database);
    const report = f.panel.evidence(f.input);
    assert.deepEqual(
        [report.reads, report.sessions, report.unknown_revision, report.matching_revision],
        [3, 2, 1, 1],
    );
    assert.equal(report.content_sha256, digest);
    assert.deepEqual(report.quality.matching.map((g) => g.kind).sort(), [
        'behavioral_evaluation',
        'official_validation',
    ]);
    assert(
        report.quality.matching.every(
            (g) => g.assurance === 'caller_assertion' && g.result === 'pass' && g.count === 1,
        ),
    );
    assert.equal(report.quality.other_content, 1);
    assert.doesNotMatch(
        JSON.stringify(report),
        /private-|synthetic-|https:|observations|\.json|event_id/,
    );
    const empty = f.panel.evidence({ ...f.input, collection: 'absent' });
    assert.equal(empty.reads, 0);
    assert.deepEqual(empty.quality.matching, []);
    const global = f.panel.open({}).skills.find((s) => s.source === 'global');
    const inspected = f.panel.inspect({ skill: global.skill });
    const limited = f.panel.evidence({
        ...f.input,
        skill: global.skill,
        base_sha256: inspected.sha256,
    });
    assert.equal(limited.reads, 3);
    assert.equal(limited.matching_revision, null);
    assert.equal(limited.quality, null);
    fs.appendFileSync(join(f.skill, 'references', 'guide.md'), '\nChanged\n');
    assert.throws(() => f.panel.evidence(f.input), { code: 'panel_conflict' });
    assert.deepEqual(fs.readFileSync(f.database), original);
    assert.equal(fs.existsSync(f.state), false);
});

test('too many quality receipts refuse the summary rather than clipping it to an apparent pass', (t) => {
    const f = fixture(t);
    const connection = new SkillEvidenceDatabaseRepository(f.database);
    try {
        const quality = new SkillQualityRepository(connection);
        for (let i = 0; i < 101; i++) quality.record(assertion());
    } finally {
        connection.close();
    }
    assert.throws(() => f.panel.evidence(f.input), { code: 'query_limit_exceeded' });
});

test('a WAL sidecar blocks a rollback-mode History lookup without creating shared memory', (t) => {
    const f = fixture(t);
    const connection = new SkillEvidenceDatabaseRepository(f.database);
    try {
        new SkillQualityRepository(connection).record(assertion());
    } finally {
        connection.close();
    }

    const original = fs.readFileSync(f.database);
    assert.deepEqual([...original.subarray(18, 20)], [1, 1]);
    const wal = `${f.database}-wal`;
    fs.writeFileSync(wal, 'leftover WAL', { flag: 'wx' });
    assert.equal(fs.existsSync(`${f.database}-shm`), false);
    const inventory = fs.readdirSync(f.root);
    assert.throws(() => f.panel.evidence(f.input), { code: 'storage_unavailable' });
    assert.deepEqual(fs.readdirSync(f.root), inventory);
    assert.deepEqual(fs.readFileSync(f.database), original);
    assert.equal(fs.readFileSync(wal, 'utf8'), 'leftover WAL');

    fs.renameSync(wal, `${wal}.saved`);
    assert.equal(f.panel.evidence(f.input).reads, 0);
});

test('stale, WAL, linked and inconsistent databases remain unavailable without writes', (t) => {
    for (const mode of ['stale', 'wal', 'linked', 'inconsistent']) {
        const f = fixture(t);
        const connection = new SkillEvidenceDatabaseRepository(f.database);
        try {
            new SkillQualityRepository(connection).record(assertion());
            if (mode === 'wal') connection.database.exec('PRAGMA journal_mode=WAL');
            if (mode === 'stale')
                connection.database.exec(
                    'DELETE FROM usage_migrations WHERE version=(SELECT max(version) FROM usage_migrations)',
                );
            if (mode === 'inconsistent')
                connection.database.exec("UPDATE usage_events SET envelope='{}'");
        } finally {
            connection.close();
        }
        const alias = join(f.root, 'alias.db');
        if (mode === 'linked') fs.symlinkSync(f.database, alias);
        const panel = mode === 'linked' ? f.create(alias) : f.panel;
        const before = fs.readFileSync(f.database);
        const inventory = fs.readdirSync(f.root);
        assert.throws(() => panel.evidence(f.input), {
            code: mode === 'stale' ? 'schema_upgrade_required' : 'storage_unavailable',
        });
        assert.deepEqual(fs.readFileSync(f.database), before);
        assert.deepEqual(fs.readdirSync(f.root), inventory);
    }
});
