import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { CatalogError, checkCatalog, syncCatalog, validateCatalogData, parseSkillSummary } from '../../../.agents/skills/skills-catalog/scripts/catalog_tools.mjs';

const PACKAGE = fileURLToPath(new URL('../../../.agents/skills/skills-catalog', import.meta.url));

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-catalog-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, 'skills'));
    fs.writeFileSync(path.join(root, 'AGENTS.md'), 'Consult `skills-catalog.json` to discover skills.\n');
    return root;
}

function skill(directory, name, description = `Use ${name} for a synthetic catalog test.`) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  tags: "catalog, tests"\n---\n\n# ${name}\n`);
}

test('global layout discovers real nested packages and produces an idempotent root catalog', (t) => {
    const root = fixture(t);
    skill(path.join(root, 'skills', 'alpha'), 'alpha');
    skill(path.join(root, 'skills', 'suite', 'models', 'beta'), 'beta');
    skill(path.join(root, 'skills', 'alpha', 'examples', 'sample'), 'sample');
    skill(path.join(root, 'skills', '.system', 'ignored'), 'ignored');

    const first = syncCatalog(root, { layout: 'global' });
    const bytes = fs.readFileSync(path.join(root, 'skills-catalog.json'));
    const second = syncCatalog(root, { layout: 'global' });
    assert.equal(first.changed, true);
    assert.equal(second.changed, false);
    assert.deepEqual(fs.readFileSync(path.join(root, 'skills-catalog.json')), bytes);
    assert.equal(fs.existsSync(path.join(path.dirname(root), 'skills-catalog.json')), false);
    const catalog = JSON.parse(bytes);
    assert.deepEqual(catalog.skills.map(({ name, path: packagePath }) => [name, packagePath]), [
        ['alpha', 'skills/alpha'], ['beta', 'skills/suite/models/beta'],
    ]);
    assert.equal(checkCatalog(root, { layout: 'global' }).changed, false);
});

test('global layout permits only same-name direct children of explicit package link roots', (t) => {
    const root = fixture(t);
    const sources = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-catalog-sources-'));
    t.after(() => fs.rmSync(sources, { recursive: true, force: true }));
    skill(path.join(sources, 'linked-skill'), 'linked-skill');
    fs.symlinkSync(path.join(sources, 'linked-skill'), path.join(root, 'skills', 'linked-skill'));

    assert.throws(() => syncCatalog(root, { layout: 'global' }), /pass an explicit --allow-package-link-root/);
    const result = syncCatalog(root, { layout: 'global', allowPackageLinkRoots: [sources] });
    assert.equal(result.packages, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'skills-catalog.json'))).skills[0].path,
        'skills/linked-skill');

    fs.unlinkSync(path.join(root, 'skills', 'linked-skill'));
    skill(path.join(sources, 'nested', 'escaped'), 'escaped');
    fs.symlinkSync(path.join(sources, 'nested', 'escaped'), path.join(root, 'skills', 'escaped'));
    assert.throws(() => syncCatalog(root, { layout: 'global', allowPackageLinkRoots: [sources] }),
        /outside the allowed package link roots/);
});

test('global discovery rejects links in grouping directories before package boundaries', (t) => {
    const root = fixture(t);
    fs.mkdirSync(path.join(root, 'skills', 'suite'));
    fs.symlinkSync(path.join(root, 'AGENTS.md'), path.join(root, 'skills', 'suite', 'linked-reference'));
    assert.throws(() => syncCatalog(root, { layout: 'global' }), /must not be a symbolic link/);
});

test('linked global discovery stops at the package budget before opening further packages', (t) => {
    const root = fixture(t);
    const sources = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-catalog-linked-budget-'));
    t.after(() => fs.rmSync(sources, { recursive: true, force: true }));
    for (let index = 0; index < 260; index += 1) {
        const name = `skill-${String(index).padStart(3, '0')}`;
        skill(path.join(sources, name), name);
        fs.symlinkSync(path.join(sources, name), path.join(root, 'skills', name));
    }
    const prefix = fs.realpathSync(sources) + path.sep;
    const open = fs.openSync;
    let packagesOpened = 0;
    t.mock.method(fs, 'openSync', (filename, ...args) => {
        if (typeof filename === 'string' && filename.startsWith(prefix) && filename.endsWith('/SKILL.md')) {
            packagesOpened += 1;
            assert.ok(packagesOpened <= 257, 'package contents read after the 256-package limit failed');
        }
        return open(filename, ...args);
    });
    assert.throws(() => syncCatalog(root, { layout: 'global', allowPackageLinkRoots: [sources] }), /at most 256 packages/);
    assert.equal(packagesOpened, 257);
    assert.equal(fs.existsSync(path.join(root, 'skills-catalog.json')), false);
});

test('catalog summaries retain equally indented metadata and reject implicit scalar types', () => {
    for (const indentation of [' ', '  ', '    ']) {
        const summary = parseSkillSummary(Buffer.from(`---\nname: alpha\ndescription: A synthetic package.\nmetadata:\n${indentation}author: Example\n${indentation}tags: "catalog, tests"\n---\n`), 'alpha');
        assert.deepEqual(summary.tags, ['catalog', 'tests']);
    }
    for (const value of ['true', 'False', 'null', '~', '42', '2.5', '1e3', '.inf', '0xFF']) {
        assert.throws(() => parseSkillSummary(Buffer.from(`---\nname: alpha\ndescription: ${value}\n---\n`), 'alpha'), /must be a string/);
        assert.equal(parseSkillSummary(Buffer.from(`---\nname: alpha\ndescription: "${value}"\n---\n`), 'alpha').description, value);
    }
});

test('global discovery bounds one directory before sorting its entries', (t) => {
    const root = fixture(t);
    skill(path.join(root, 'skills', 'alpha'), 'alpha');
    for (let index = 0; index <= 16384; index++) {
        fs.writeFileSync(path.join(root, 'skills', `entry-${index}`), '');
    }
    assert.throws(() => syncCatalog(root, { layout: 'global' }), /exceeds 16384 entries/);
});

test('catalog output and collection roots reject symbolic and hard links', (t) => {
    const root = fixture(t);
    skill(path.join(root, 'skills', 'alpha'), 'alpha');
    const outside = path.join(root, 'outside.json');
    fs.writeFileSync(outside, '{}\n');
    fs.symlinkSync(outside, path.join(root, 'skills-catalog.json'));
    assert.throws(() => syncCatalog(root, { layout: 'global' }), /regular, non-linked file/);
    fs.unlinkSync(path.join(root, 'skills-catalog.json'));
    fs.linkSync(outside, path.join(root, 'skills-catalog.json'));
    assert.throws(() => syncCatalog(root, { layout: 'global' }), /regular, non-linked file/);

    const linkedRoot = `${root}-link`;
    fs.symlinkSync(root, linkedRoot);
    t.after(() => fs.rmSync(linkedRoot, { force: true }));
    assert.throws(() => syncCatalog(linkedRoot, { layout: 'global' }), /collection root must be a real directory/);
});

test('repository discovery stops at its entry budget before reading package metadata', (t) => {
    const root = fixture(t);
    const directory = path.join(root, '.agents', 'skills');
    fs.mkdirSync(directory, { recursive: true });
    for (let index = 0; index < 258; index++) fs.mkdirSync(path.join(directory, `package-${index}`));
    assert.throws(() => syncCatalog(root), /repository discovery exceeds 257 entries/);
    assert.equal(fs.existsSync(path.join(root, 'skills-catalog.json')), false);
});

test('global paths validate but traversal and name mismatches do not', () => {
    const entry = {
        name: 'beta', path: 'skills/suite/models/beta',
        description: 'Use beta for a synthetic catalog test.', tags: ['catalog']
    };
    assert.equal(validateCatalogData({ schema_version: 1, skills: [entry] }).skills[0].name, 'beta');
    for (const invalid of ['skills/../beta', 'skills/suite/alpha', '/skills/beta']) {
        assert.throws(() => validateCatalogData({ schema_version: 1, skills: [{ ...entry, path: invalid }] }), CatalogError);
    }
});

test('copied skills-catalog package runs without sibling packages', (t) => {
    const root = fixture(t);
    skill(path.join(root, 'skills', 'alpha'), 'alpha');
    const installation = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-catalog-installation-'));
    t.after(() => fs.rmSync(installation, { recursive: true, force: true }));
    fs.cpSync(PACKAGE, path.join(installation, 'skills-catalog'), { recursive: true });
    const helper = path.join(installation, 'skills-catalog', 'scripts', 'catalog_tools.mjs');
    const result = spawnSync(process.execPath, [helper, 'sync', root, '--layout', 'global'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).catalog, path.join(fs.realpathSync.native(root), 'skills-catalog.json'));
    assert.equal(fs.existsSync(path.join(installation, 'skill-authoring')), false);
});

test('catalog sync and check ignore comments only after a closed quoted scalar', (t) => {
    const root = fixture(t);
    const directory = path.join(root, 'skills', 'alpha');
    const options = { layout: 'global' };
    const text = 'Use "alpha" for a # tag and a user\'s request.';
    for (const quoted of [JSON.stringify(text), "'" + text.replaceAll("'", "''") + "'"]) {
        skill(directory, 'alpha', quoted + ' # explanation');
        syncCatalog(root, options);
        assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'skills-catalog.json'))).skills[0].description, text);
        assert.equal(checkCatalog(root, options).changed, false);
        for (const malformed of [quoted.slice(0, -1) + ' # missing quote', quoted + '# no separator']) {
            skill(directory, 'alpha', malformed);
            assert.throws(() => syncCatalog(root, options), /invalid quoting/);
            assert.throws(() => checkCatalog(root, options), /invalid quoting/);
        }
    }
});
