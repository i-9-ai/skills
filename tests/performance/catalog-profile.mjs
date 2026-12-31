// SPDX-License-Identifier: Apache-2.0
// After npm ci on Node 24, run node tests/performance/catalog-profile.mjs.
// Run from each revision with this same file. Timings exclude setup and process startup.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    checkCatalog,
    CatalogError,
} from '../../.agents/skills/skills-catalog/scripts/catalog_tools.mjs';
import { SkillDiscoveryRepository } from '../../src/repository/SkillDiscoveryRepository.ts';
import { CollectionValidationService } from '../../src/service/CollectionValidationService.ts';

function medianMs(run) {
    run();
    run();
    const samples = Array.from({ length: 9 }, () => {
        const start = performance.now();
        run();
        return performance.now() - start;
    });
    return samples.sort((a, b) => a - b)[4].toFixed(2);
}

function profile(root, count) {
    const directory = join(root, 'skills');
    const vendor = join(root, 'external');
    mkdirSync(directory);
    mkdirSync(vendor);
    let entrypointBytes = 0;
    const skills = Array.from({ length: count }, (_, index) => {
        const name = 'sample-' + String(index).padStart(4, '0');
        const description = 'A synthetic package for catalog validation.';
        const entrypoint = `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
        const target = join(index < 16 ? vendor : directory, name);
        mkdirSync(target);
        writeFileSync(join(target, 'SKILL.md'), entrypoint);
        if (index < 16) symlinkSync(target, join(directory, name), 'dir');
        entrypointBytes += Buffer.byteLength(entrypoint);
        return { name, path: 'skills/' + name, description, tags: [] };
    });
    const catalog = JSON.stringify({ schema_version: 1, skills }, null, 2) + '\n';
    writeFileSync(join(root, 'skills-catalog.json'), catalog);

    const options = { layout: 'global', allowPackageLinkRoots: [vendor] };
    let checkMs;
    try {
        checkMs = medianMs(() => assert.equal(checkCatalog(root, options).packages, count));
    } catch (error) {
        if (!(
            error instanceof CatalogError &&
            count > 256 &&
            /between 1 and 256 skills/.test(error.message)
        ))
            throw error;
        checkMs = 'refused (256)';
    }

    const discovery = new SkillDiscoveryRepository();
    const discoveryMs = medianMs(() => {
        const result = discovery.read([{ directory, label: 'fixture' }]);
        assert.deepEqual(result.warnings, []);
        assert.equal(result.skills.length, count);
    });
    console.log(
        [count, entrypointBytes, Buffer.byteLength(catalog), checkMs, discoveryMs].join('\t'),
    );
}

console.log(process.version, process.platform, process.arch, '2 warmups, 9 samples, medians');
console.log('count\tSKILL.md bytes\tJSON bytes\tcheck ms\tdiscovery ms');
for (const count of [249, 256, 257, 265, 1024]) {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'catalog-profile-'));
    try {
        profile(root, count);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

const validator = new CollectionValidationService();
console.log(
    'Repository validation ms',
    medianMs(() => validator.validateRepository()),
);
