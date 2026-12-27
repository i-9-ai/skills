// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

test('build uses the declared compiler binary when only its package manifest is exported', t => {
    const root = mkdtempSync(join(tmpdir(), 'i9-build-compiler-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const write = (path, content) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content);
    };
    write('package.json', '{"type":"module"}');
    write('.github/scripts/build.mjs', readFileSync('.github/scripts/build.mjs', 'utf8'));
    write('node_modules/typescript/package.json', JSON.stringify({
        name: 'typescript', type: 'module', exports: { './package.json': './package.json' },
        bin: { tsc: './compiler/entry.mjs' },
    }));
    write('node_modules/typescript/compiler/entry.mjs', `
        import fs from 'node:fs';
        fs.appendFileSync('calls.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');
        if (process.argv.includes('--project')) {
            fs.mkdirSync('dist/transport', { recursive: true });
            fs.writeFileSync('dist/transport/BuildSourceReceiptRunner.js',
                "import fs from 'node:fs'; fs.writeFileSync('receipt-ran', 'yes');");
        } else if (process.env.SYNTHETIC_TYPECHECK_FAILURE) process.exit(1);
    `);
    write('dist/previous-build', 'preserve until typecheck succeeds');
    const script = join(root, '.github/scripts/build.mjs');
    const rejected = spawnSync(process.execPath, [script], {
        cwd: root, env: { ...process.env, SYNTHETIC_TYPECHECK_FAILURE: '1' }, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(rejected.status, 1);
    assert.equal(existsSync(join(root, 'dist/previous-build')), true);
    const result = spawnSync(process.execPath, [script], {
        cwd: tmpdir(), env: { ...process.env, SYNTHETIC_TYPECHECK_FAILURE: '' }, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse),
        [['--noEmit'], ['--noEmit'], ['--project', 'tsconfig.build.json']]);
    assert.equal(existsSync(join(root, 'dist/previous-build')), false);
    assert.equal(readFileSync(join(root, 'receipt-ran'), 'utf8'), 'yes');
});
