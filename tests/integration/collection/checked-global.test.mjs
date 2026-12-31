// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { checkCatalog, parseSkillSummary, syncCatalog, validateCatalogData } from '../../../.agents/skills/skills-catalog/scripts/catalog_tools.mjs';
import { validateCatalogData as validateIndex } from '../../../.agents/skills/skills-catalog-index/scripts/catalog_data.mjs';
import { SkillCatalogService } from '../../../src/service/SkillCatalogService.ts';
import { SkillDiscoveryRepository } from '../../../src/repository/SkillDiscoveryRepository.ts';
import { SkillReadIdentityRepository } from '../../../src/repository/SkillReadIdentityRepository.ts';

const summary = (text, layout = 'global') =>
    parseSkillSummary(Buffer.from('---\nname: guide\ndescription: ' + text + '\n---\n'), 'guide', layout);

test('both v1 readers and the parser agree on the two code point limits', () => {
    for (const [layout, prefix, max] of [['global', 'skills', 1024], ['repository', '.agents/skills', 220]]) {
        for (const size of [220, 221, 1024, 1025]) {
            const description = '🌿'.repeat(size);
            const row = { name: 'guide', path: prefix + '/guide', tags: [], description };
            const catalog = {schema_version: 1, skills: [row]};
            for (const read of [() => summary(description, layout), () => validateCatalogData(catalog),
                () => validateIndex(catalog)]) {
                if (size > max) assert.throws(read, /description/);
                else assert.doesNotThrow(read);
            }
        }
    }
});

test('global descriptions preserve wrapped triggers and reject ambiguous continuations', () => {
    for (const text of ['Handle reports  \n  except drafts.', "'Read the user''s file\n  only: after approval.\n\n  '",
        ...['|', '|-', '>', '>-'].map(style => style + '\n  Open invoices\n  unless disputed.')]) {
        const decoded = parse('description: ' + text + '\n').description.trim().replace(/\s+/gu, ' ');
        assert.equal(summary(text).description, decoded);
    }
    for (const value of ['bad # closed\n  ignored', 'bad\n  mapping: value', 'bad\n\tindent',
        'bad\n# comment\n  trailing', 'bad\n"description": duplicate', '|\n    first\n  second',
        '"closed"\n  suffix', 'plain\n  ' + 'x'.repeat(1024)]) assert.throws(() => summary(value));
});

function fixture(t) {
    const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'checked-source-')));
    t.after(() => fs.rmSync(root, {recursive:true, force:true}));
    const collection = join(root, 'collection');
    const skills = join(collection, 'skills');
    const manifest = join(collection, 'skills-catalog.json');
    const vendor = join(root, 'vendor');
    const target = join(root, 'owner/guide/SKILL.md');
    const link = join(skills, 'guide/SKILL.md');
    const source = join(vendor, 'extra/SKILL.md');
    const write = (file, desc) => {
        fs.mkdirSync(dirname(file), {recursive:true});
        fs.writeFileSync(file, '---\nname: ' + dirname(file).split('/').at(-1) + '\ndescription: ' + desc + '\n---\n');
    };
    write(target, 'Managed metadata.');
    write(source, 'External metadata.');
    fs.mkdirSync(dirname(link), {recursive:true});
    fs.symlinkSync(target, link);
    fs.symlinkSync(dirname(source), join(skills, 'extra'));
    const pin = createHash('sha256').update('extra\n').digest('hex');
    const options = {collection, layout:'global', allowEntrypoints:[target], expectedLinkSet:pin, allowPackageLinkRoots:[vendor]};
    syncCatalog(collection, options);
    return {root,collection,skills,manifest,vendor,target,link,source,write,options};
}

test('exact paths preserve source ownership and never confer telemetry identity', t => {
    const {root,collection,manifest,skills,vendor,link,target,source,options,write} = fixture(t);
    const before = fs.readFileSync(manifest);
    const deny = (extra = {}) => {
        assert.throws(() => syncCatalog(collection,{...options,...extra}));
        assert.deepEqual(fs.readFileSync(manifest),before);
    };
    deny({allowEntrypoints:[]});
    deny({allowEntrypoints:[target,target]});
    deny({allowEntrypoints:[dirname(target) + '/../guide/SKILL.md']});
    deny({expectedLinkSet:'0'.repeat(64)});
    deny({allowPackageLinkRoots:[vendor,root]});
    deny({allowPackageLinkRoots:[join(root,'absent')]});
    const discovery = new SkillDiscoveryRepository();
    const checked = discovery.read([],options);
    assert.deepEqual(checked.skills.map(row => row.canonicalPath),[dirname(source),dirname(link)]);
    assert.equal(new SkillReadIdentityRepository(discovery, {allowIncompleteDiscovery:true})
        .identify(link,[{directory:skills,label:'global'}]), undefined);
    const other = join(root, 'another/guide/SKILL.md');
    write(other,'Managed metadata.');
    fs.unlinkSync(link);
    fs.symlinkSync(other,link);
    deny();
    const unavailable = discovery.read([{directory:skills,label:'project'}],options);
    assert.equal(unavailable.globalCatalogUnavailable,true);
    assert.deepEqual(unavailable.skills,[]);
    fs.unlinkSync(link);
    fs.symlinkSync(target,link);
    fs.linkSync(target,join(root,'hidden-copy'));
    deny();
    fs.unlinkSync(join(root,'hidden-copy'));
    fs.symlinkSync(join(vendor,'new'),join(skills,'new'));
    deny();
    fs.unlinkSync(join(skills,'new'));
    fs.unlinkSync(join(skills,'extra'));
    fs.symlinkSync(join(vendor,'extra') + '/../extra',join(skills,'extra'));
    deny();
});

test('ACL uncertainty, shared writers and changed identities stop replacement', t => {
    const {collection,manifest,target,source,options,write} = fixture(t);
    const before = fs.readFileSync(manifest);
    write(target,'A reviewed update.');
    const original = childProcess.spawnSync;
    for(const output of ['marker','extended','unavailable']) {
        const stub = t.mock.method(childProcess,'spawnSync', (file,args,settings) => {
            assert.equal(file,'/bin/ls');
            assert.ok(args.includes(target) && args.includes(source));
            const result = original(file,args,settings);
            if(output === 'marker') result.stdout = result.stdout.replace(/^(.{10})[@.]? /,'$1+ ');
            else if(output === 'extended') result.stdout += ' 0: group:example allow write\n';
            else result.status = 1;
            return result;
        });
        assert.throws(() => syncCatalog(collection,options),/ACL/);
        stub.mock.restore();
    }
    const stat = fs.lstatSync;
    const stub = t.mock.method(fs,'lstatSync', (file,...args) => {
        const info = stat(file,...args);
        if(file === target) info.mode |= 0o020n;
        return info;
    });
    assert.throws(() => syncCatalog(collection,options),/private-writer/);
    stub.mock.restore();
    for (const file of [target,source]) {
        const flush = fs.fsyncSync;
        const hook = t.mock.method(fs,'fsyncSync',fd => {
            flush(fd);
            fs.copyFileSync(file,file+'.new');
            fs.renameSync(file+'.new',file);
        });
        assert.throws(() => syncCatalog(collection,options),/changed/);
        hook.mock.restore();
        assert.deepEqual(fs.readFileSync(manifest),before);
        assert.deepEqual(fs.readdirSync(collection).sort(),['skills','skills-catalog.json']);
    }
    assert.deepEqual(syncCatalog(collection,options).refreshed,['guide']);
    assert.equal(checkCatalog(collection,options).changed,false);
});

test('the checked inventory retains 98 tail-only triggers and exclusions under the unchanged search matcher', t => {
    const {collection,skills,options,write} = fixture(t);
    for (let i=0;i<98;i++) write(join(skills,'sample-'+i,'SKILL.md'),
        'Use for selected reports. '.repeat(10) + 'Match clause-'+i+'-only. Exclude hold-'+i+'-cases.');
    syncCatalog(collection,options);
    const rows = new SkillDiscoveryRepository().read([],options).skills.map(s => ({...s,tags:[]}));
    const search = new SkillCatalogService({catalog:()=>({skills:rows})});
    for (let i=0;i<98;i++) {
        for (const query of ['clause-'+i+'-only','hold-'+i+'-cases']) {
            assert.equal(rows.some(row=>row.description.slice(0,220).includes(query)),false);
            assert.deepEqual(search.search({query}).skills.map(s=>s.name),['sample-'+i]);
        }
    }
    assert.equal(search.search({query:'unknown-tail'}).total,0);
});

test('the last ACL query cannot mask replacement of an owner, vendor source or destination', t => {
    const {collection,manifest,target,source,options,write} = fixture(t);
    const before = fs.readFileSync(manifest);
    write(target,'First update.');
    const original = childProcess.spawnSync;
    for (const file of [target,source,manifest]) {
        let changed = false;
        const stub = t.mock.method(childProcess,'spawnSync', (...args) => {
            if (!changed && fs.readdirSync(collection).some(name=>name.startsWith('.skills-catalog.json.tmp-'))) {
                changed = true;
                fs.writeFileSync(file+'.replacement',file===manifest ? 'concurrent edit' : fs.readFileSync(file));
                fs.renameSync(file+'.replacement',file);
            }
            return original(...args);
        });
        assert.throws(() => syncCatalog(collection,options),/changed/);
        stub.mock.restore();
        assert.equal(changed,true);
        assert.deepEqual(fs.readFileSync(manifest),file===manifest ? Buffer.from('concurrent edit') : before);
        assert.deepEqual(fs.readdirSync(collection).sort(),['skills','skills-catalog.json']);
    }
});

test('a failure after publication reports replacement and does not hide the postimage', t => {
    const {collection,manifest,target,options,write} = fixture(t);
    write(target,'First update.');
    const rename = fs.renameSync;
    t.mock.method(fs,'renameSync',(from,to)=>{
        rename(from,to);
        write(target,'Concurrent update.');
    });
    assert.throws(()=>syncCatalog(collection,options),/was replaced but verification failed/);
    assert.match(fs.readFileSync(manifest,'utf8'),/First update/);
    assert.throws(()=>checkCatalog(collection,options),/stale/);
});

test('a different file at the staging name is never published or unlinked', t => {
    const {collection,manifest,target,options,write} = fixture(t);
    const before = fs.readFileSync(manifest);
    write(target,'First update.');
    let staged;
    const original = childProcess.spawnSync;
    t.mock.method(childProcess, 'spawnSync', (...args) => {
        const name = fs.readdirSync(collection).find(entry=>entry.startsWith('.skills-catalog.json.tmp-'));
        if (name && !staged) {
            staged = join(collection,name);
            fs.writeFileSync(staged+'.new','unrelated');
            fs.renameSync(staged+'.new',staged);
        }
        return original(...args);
    });
    assert.throws(()=>syncCatalog(collection,options),/changed/);
    assert.deepEqual(fs.readFileSync(manifest),before);
    assert.equal(fs.readFileSync(staged,'utf8'),'unrelated');
});
