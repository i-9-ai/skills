// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
    chmodSync,
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { COMMANDS } from '../../src/index.ts';
import { SkillReadRepository } from '../../src/repository/SkillReadRepository.ts';
import { treeBytes } from '../unit/fixture/SkillBumpFixture.mjs';
import { fixture as nativePilotFixture } from '../helpers/NativePilotFixture.mjs';
import { skillPanelFixture } from '../unit/fixture/SkillPanelFixture.mjs';
import {
    catalog as evidenceCatalog,
    follow,
    lifecycle,
    member,
    period,
} from '../unit/fixture/SkillEvidenceFixture.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));

test('clean source prepares an allowlisted artifact that runs from node_modules without development dependencies', (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'i9-packed-cli-')));
    let retainedRuntime;
    const runtimeModes = (file, readonly) => {
        const info = lstatSync(file);
        assert.equal(info.isSymbolicLink(), false, 'Retained runtime must not follow links');
        if (info.isDirectory()) {
            // Restore directory writes before traversing for disposable cleanup.
            if (!readonly) chmodSync(file, 0o700);
            for (const name of readdirSync(file)) runtimeModes(join(file, name), readonly);
            if (readonly) chmodSync(file, 0o500);
            return;
        }
        chmodSync(file, readonly ? 0o400 : 0o600);
    };
    t.after(() => {
        if (retainedRuntime && existsSync(retainedRuntime)) runtimeModes(retainedRuntime, false);
        rmSync(root, { recursive: true, force: true });
    });
    const config = join(root, 'user.npmrc');
    const globalConfig = join(root, 'global.npmrc');
    const home = join(root, 'home');
    mkdirSync(home);
    writeFileSync(config, '');
    writeFileSync(globalConfig, '');
    const environment = {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: home,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_SYSTEM: '/dev/null',
        NODE_DISABLE_COMPILE_CACHE: '1',
        npm_config_cache: join(root, 'npm-cache'),
        npm_config_userconfig: config,
        npm_config_globalconfig: globalConfig,
        npm_config_update_notifier: 'false',
        npm_config_audit: 'false',
        npm_config_fund: 'false',
    };
    delete environment.PLUGIN_DATA;
    delete environment.CLAUDE_PLUGIN_DATA;
    const run = (command, args, cwd = repository) => {
        const result = spawnSync(command, args, {
            cwd,
            env: environment,
            encoding: 'utf8',
            timeout: 30000,
        });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
    };
    // A Git consumer starts with tracked source, never the checkout's ignored dist.
    // Reuse existing build dependencies without installing or fetching anything.
    const cleanSource = join(root, 'source');
    mkdirSync(cleanSource);
    for (const path of [
        'package.json',
        'package-lock.json',
        '.codex-plugin/plugin.json',
        'assets/plugin-icon.png',
        'assets/skill-panel.html',
        'assets/skill-panel-icon.svg',
        'assets/native-pilot',
        'tsconfig.json',
        'tsconfig.build.json',
        '.github/scripts/build.mjs',
        'src',
        'bin',
        '.agents/skills',
        'skills-catalog.json',
        'docs',
        'README.md',
        'LICENSE',
        'NOTICE',
    ]) {
        const target = join(cleanSource, path);
        mkdirSync(dirname(target), { recursive: true });
        cpSync(join(repository, path), target, { recursive: true });
    }
    symlinkSync(join(repository, 'node_modules'), join(cleanSource, 'node_modules'), 'dir');
    assert.equal(existsSync(join(cleanSource, 'dist')), false);
    const packResult = JSON.parse(
        run('npm', ['pack', '--json', '--pack-destination', root], cleanSource),
    );
    assert.equal(existsSync(join(cleanSource, 'dist/index.js')), true);
    const packed = Array.isArray(packResult) ? packResult[0] : packResult['@i-9.ai/skills'];
    assert.equal(packed?.name, '@i-9.ai/skills');
    const names = packed.files.map((file) => file.path);
    assert.ok(names.includes('dist/index.js'));
    assert.ok(names.includes('dist/source-receipt.json'));
    assert.ok(names.includes('bin/index.mjs'));
    const sourceCatalog = JSON.parse(readFileSync(join(repository, 'skills-catalog.json')));
    for (const skill of sourceCatalog.skills) {
        assert.ok(names.includes(skill.path + '/SKILL.md'), skill.name);
    }
    for (const name of names) {
        assert.ok(!name.startsWith('/') && !name.split('/').includes('..'), name);
        assert.match(
            name,
            /^(?:bin\/index\.(?:mjs|md)|dist\/(?:.*\.js|source-receipt\.json)|\.codex-plugin\/plugin\.json$|assets\/(?:plugin-icon\.png$|skill-panel\.html$|skill-panel-icon\.svg$|native-pilot\/)|\.agents\/skills\/|skills-catalog\.json|docs\/|package\.json|README\.md|LICENSE|NOTICE)/,
        );
        assert.doesNotMatch(name, /^(?:src|tests|\.work|tmp|\.codex|\.github|node_modules)\//);
        assert.ok(!name.endsWith('.ts'), name);
        assert.ok(!name.split('/').includes('.DS_Store'), name);
    }

    const modules = join(root, 'consumer', 'node_modules');
    const installed = join(modules, '@i-9.ai', 'skills');
    mkdirSync(installed, { recursive: true });
    run(
        'tar',
        ['-xzf', join(root, packed.filename), '--strip-components=1', '-C', installed],
        root,
    );
    // Use only locked, already installed production dependencies; never install or fetch.
    const dependencies = run('npm', ['ls', '--omit=dev', '--all', '--parseable'])
        .trim()
        .split('\n')
        .slice(1);
    const sourceModules = join(repository, 'node_modules');
    for (const source of [...new Set(dependencies)]) {
        const relativePath = relative(sourceModules, resolve(source));
        assert.ok(relativePath && !relativePath.startsWith('..' + sep) && relativePath !== '..');
        const target = join(modules, relativePath);
        mkdirSync(dirname(target), { recursive: true });
        cpSync(source, target, { recursive: true });
    }
    assert.equal(existsSync(join(modules, 'typescript')), false);
    assert.equal(existsSync(join(installed, 'src')), false);
    assert.ok(names.includes('assets/native-pilot/pilot.template.json'));
    assert.ok(names.includes('assets/native-pilot/codex/schemas/LICENSE'));
    assert.ok(names.includes('assets/native-pilot/codex/schemas/NOTICE'));
    assert.ok(names.includes('NOTICE'));
    assert.ok(names.includes('assets/skill-panel.html'));
    assert.ok(names.includes('assets/skill-panel-icon.svg'));
    const panel = skillPanelFixture(t);
    const globalPanel = join(panel.root, 'global references');
    mkdirSync(globalPanel, { recursive: true });
    cpSync(panel.skill, join(globalPanel, 'global-example'), { recursive: true });
    writeFileSync(
        join(globalPanel, 'global-example', 'SKILL.md'),
        panel.before.replace('name: example-skill', 'name: global-example'),
    );
    const panelProgram = `
        import { SkillPanelService } from ${JSON.stringify(pathToFileURL(join(installed, 'dist/service/SkillPanelService.js')).href)};
        import { SkillPanelConfiguration } from ${JSON.stringify(pathToFileURL(join(installed, 'dist/config/SkillPanelConfiguration.js')).href)};
        const service = new SkillPanelService(new SkillPanelConfiguration(${JSON.stringify(panel.collection)}, ${JSON.stringify(panel.state)}));
        const before = service.inspect({skill:'example-skill'});
        const proposed = service.propose({skill:'example-skill',base_sha256:before.package_sha256,after:before.text.replace('2. Produce the reviewable result.','2. Produce the reviewable result with performed checks.'),rationale:'Verify the installed local change workflow.'});
        const approval = {action:'apply',proposal_id:proposed.proposal_id,base_sha256:proposed.base_sha256,candidate_sha256:proposed.candidate_sha256,approved:true};
        const applied = service.apply(approval);
        const recovered = service.recover({...approval,action:'recover'});
        console.log(JSON.stringify({resource:service.resource().mimeType,local:proposed.validation.local.status,applied:applied.status,recovered:recovered.status,restored:service.inspect({skill:'example-skill'}).package_sha256===before.package_sha256}));
    `;
    assert.deepEqual(
        JSON.parse(run(process.execPath, ['--input-type=module', '-e', panelProgram], root)),
        {
            resource: 'text/html;profile=mcp-app',
            local: 'passed',
            applied: 'applied',
            recovered: 'recovered',
            restored: true,
        },
    );
    const panelFrames = [
        {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
                protocolVersion: '2025-11-25',
                capabilities: {},
                clientInfo: { name: 'fixture-client', version: '1' },
            },
        },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        {
            jsonrpc: '2.0',
            id: 3,
            method: 'resources/read',
            params: {
                uri: 'ui://i9-skills/skill-panel/v1.html',
                _meta: { progressToken: 'fixture-resource' },
            },
        },
        { jsonrpc: '2.0', id: 4, method: 'resources/templates/list' },
        {
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: { name: 'skill_panel_open', arguments: {} },
        },
    ];
    const panelClient = spawnSync(
        process.execPath,
        [
            join(installed, 'dist/transport/PluginMcpServer.js'),
            '--host',
            'codex',
            '--panel-collection',
            panel.collection,
            '--panel-state',
            panel.state,
            '--panel-global-collection',
            globalPanel,
        ],
        {
            cwd: root,
            env: environment,
            encoding: 'utf8',
            timeout: 10000,
            input: panelFrames.map(JSON.stringify).join('\n') + '\n',
        },
    );
    assert.equal(panelClient.status, 0, panelClient.stderr);
    const panelReplies = panelClient.stdout.trim().split('\n').map(JSON.parse);
    const opening = panelReplies
        .find((reply) => reply.id === 2)
        .result.tools.find((tool) => tool.name === 'skill_panel_open');
    assert.equal(opening.title, 'I-9 Skills');
    assert.equal(opening.icons?.length, 2);
    assert.deepEqual(
        opening.icons.map((icon) => icon.theme),
        ['light', 'dark'],
    );
    const mark = readFileSync(join(installed, 'assets/skill-panel-icon.svg'), 'utf8');
    assert.doesNotMatch(mark, /<(?:rect|script|text|image|foreignObject)\b|(?:href|onload)=/i);
    for (const [index, color] of ['#000000', '#FFFFFF'].entries()) {
        const icon = opening.icons[index];
        assert.equal(icon.mimeType, 'image/svg+xml');
        assert.equal(icon.src.split(',')[0], 'data:image/svg+xml;base64');
        assert.equal(
            Buffer.from(icon.src.split(',')[1], 'base64').toString('utf8'),
            mark.replaceAll('currentColor', color),
        );
        assert.doesNotMatch(
            Buffer.from(icon.src.split(',')[1], 'base64').toString('utf8'),
            /currentColor/,
        );
    }
    assert.equal(
        panelReplies.find((reply) => reply.id === 3).result.contents[0].text,
        readFileSync(join(installed, 'assets/skill-panel.html'), 'utf8'),
    );
    assert.deepEqual(panelReplies.find((reply) => reply.id === 4).result, {
        resourceTemplates: [],
    });
    const globalRow = panelReplies
        .find((reply) => reply.id === 5)
        .result.structuredContent.skills.find((row) => row.source === 'global');
    assert.equal(globalRow.name, 'global-example');
    assert.equal(globalRow.read_only, true);
    const pilotSelection = nativePilotFixture(t).contract;
    pilotSelection.runtime_layout = 'compiled-js';
    pilotSelection.observer.entrypoint = 'dist/transport/NativePilotNativeObserverRunner.js';
    const pilotTemplateCheck = JSON.parse(
        run(
            process.execPath,
            [
                '--input-type=module',
                '-e',
                `
                    import assert from 'node:assert/strict';
                    import { readFileSync } from 'node:fs';
                    import { pathToFileURL } from 'node:url';

                    const { NativePilotContractValidator } = await import(pathToFileURL(process.argv[1]).href);
                    const template = JSON.parse(readFileSync(process.argv[2], 'utf8'));
                    const selection = JSON.parse(process.argv[3]);
                    const validator = new NativePilotContractValidator();
                    assert.equal(template.runtime_layout, null);
                    assert.ok(validator.inspect(template).missing.includes('runtime_layout'));
                    assert.throws(() => validator.resolved(template), /Unresolved execution gates/);

                    const fillUnresolved = (value, selected) => {
                        if (value === null) return selected;
                        if (typeof value !== 'object' || Array.isArray(value)) return value;

                        return Object.fromEntries(Object.entries(value).map(([key, item]) => [
                            key, fillUnresolved(item, selected[key]),
                        ]));
                    };
                    const contract = fillUnresolved(template, selection);
                    assert.deepEqual(validator.resolved(contract), contract);
                    for (const layout of ['source-ts', 'unknown']) {
                        assert.throws(() => validator.inspect({ ...contract, runtime_layout: layout }),
                            /runtime_layout: invalid resolved value/);
                    }
                    assert.throws(() => validator.inspect({ ...contract,
                        observer: { ...contract.observer, entrypoint: 'src/transport/NativePilotNativeObserverRunner.ts' },
                    }), /observer.entrypoint: invalid resolved value/);

                    console.log(JSON.stringify({ draft: 'blocked', resolved: contract.runtime_layout, mismatched: 'rejected' }));
                `,
                join(installed, 'dist/validator/NativePilotContractValidator.js'),
                join(installed, 'assets/native-pilot/pilot.template.json'),
                JSON.stringify(pilotSelection),
            ],
            root,
        ),
    );
    assert.deepEqual(pilotTemplateCheck, {
        draft: 'blocked',
        resolved: 'compiled-js',
        mismatched: 'rejected',
    });
    const schemaCheck = JSON.parse(
        run(
            process.execPath,
            [
                '--input-type=module',
                '-e',
                [
                    'import { pathToFileURL } from "node:url";',
                    'const { NativeCodexSchemaRepository } = await import(pathToFileURL(process.argv[1]).href);',
                    'const { NativeCodexSchemaConfiguration } = await import(pathToFileURL(process.argv[3]).href);',
                    'const repository = new NativeCodexSchemaRepository(process.argv[2]);',
                    'const names = Object.keys(NativeCodexSchemaConfiguration.identity.files);',
                    'for (const name of names) repository.get(name);',
                    'console.log(JSON.stringify({ schemas: names.length }));',
                ].join('\n'),
                join(installed, 'dist/repository/NativeCodexSchemaRepository.js'),
                join(installed, 'assets/native-pilot/codex/schemas'),
                join(installed, 'dist/config/NativeCodexSchemaConfiguration.js'),
            ],
            root,
        ),
    );
    assert.equal(schemaCheck.schemas, 36);
    const installedManifest = JSON.parse(readFileSync(join(installed, 'package.json')));
    assert.equal(installedManifest.private, false);
    assert.deepEqual(installedManifest.publishConfig, {
        access: 'public',
        registry: 'https://registry.npmjs.org/',
        tag: 'latest',
    });
    const launcher = join(installed, 'bin/index.mjs');
    assert.match(run(process.execPath, [launcher, '--help'], root), /TOPICS/);
    for (const route of Object.keys(COMMANDS)) {
        const help = run(process.execPath, [launcher, ...route.split(':'), '--help'], root);
        assert.match(help, /USAGE/u, route);
        assert.ok(help.includes(`i9-skills ${route.replaceAll(':', ' ')}`), route);
    }
    const managedConsumer = join(root, 'managed-consumer');
    mkdirSync(managedConsumer);
    const managedArgs = ['--project', managedConsumer, '--strategy', 'skills'];
    const installPreview = JSON.parse(
        run(process.execPath, [launcher, 'skills', 'install', ...managedArgs], root),
    );
    assert.equal(installPreview.written, false);
    assert.equal(existsSync(join(managedConsumer, '.agents')), false);
    const managedInstalled = JSON.parse(
        run(process.execPath, [launcher, 'skills', 'install', ...managedArgs, '--write'], root),
    );
    assert.equal(managedInstalled.written, true);
    for (const skill of sourceCatalog.skills) {
        assert.deepEqual(
            readFileSync(join(managedConsumer, '.agents/skills', skill.name, 'SKILL.md')),
            readFileSync(join(installed, skill.path, 'SKILL.md')),
        );
    }
    assert.equal(
        JSON.parse(
            run(process.execPath, [launcher, 'skills', 'upgrade', ...managedArgs, '--write'], root),
        ).written,
        false,
    );
    assert.equal(
        JSON.parse(run(process.execPath, [launcher, 'skills', 'status', ...managedArgs], root))
            .changing,
        false,
    );
    assert.equal(
        JSON.parse(
            run(
                process.execPath,
                [launcher, 'skills', 'uninstall', ...managedArgs, '--write'],
                root,
            ),
        ).written,
        true,
    );
    assert.equal(existsSync(join(managedConsumer, '.agents/skills/skill-authoring')), false);
    assert.equal(
        JSON.parse(run(process.execPath, [launcher, 'skills', 'recover', ...managedArgs], root))
            .written,
        false,
    );

    const implicitValidation = spawnSync(process.execPath, [launcher, 'repo', 'validate'], {
        cwd: root,
        env: environment,
        encoding: 'utf8',
        timeout: 30000,
    });
    assert.notEqual(implicitValidation.status, 0);
    assert.match(implicitValidation.stderr, /Missing required flag project/);
    assert.match(
        run(
            process.execPath,
            [launcher, 'context', 'available-skills', '--project', root, '--no-global'],
            root,
        ),
        /No readable/,
    );
    const hooks = JSON.parse(
        run(process.execPath, [launcher, 'hook', 'session-config', '--host', 'gemini'], root),
    );
    assert.equal(hooks.hooks.SessionStart[0].hooks[0].timeout, 3000);
    const catalog = JSON.parse(
        run(
            process.execPath,
            [launcher, 'catalog', 'check', '--collection', installed, '--layout', 'repository'],
            root,
        ),
    );
    assert.equal(catalog.packages, sourceCatalog.skills.length);

    const search = JSON.parse(
        run(
            process.execPath,
            [launcher, 'catalog', 'search', '--query', 'skill-authoring', '--limit', '1'],
            root,
        ),
    );
    assert.deepEqual(
        search.skills.map((skill) => skill.name),
        ['skill-authoring'],
    );
    assert.equal(search.provenance.resolved_git_sha, null);
    assert.deepEqual(search.provenance.source_provenance, {
        status: 'unavailable',
        build_verification: 'unavailable',
        integrity: 'unavailable',
        reason: 'not_git_source',
        receipt_sha256: createHash('sha256')
            .update(readFileSync(join(installed, 'dist/source-receipt.json')))
            .digest('hex'),
    });
    const resource = JSON.parse(
        run(process.execPath, [launcher, 'catalog', 'read', '--skill', 'skill-authoring'], root),
    );
    assert.equal(
        resource.content,
        readFileSync(join(installed, '.agents/skills/skill-authoring/SKILL.md'), 'utf8'),
    );
    const overview = JSON.parse(
        run(process.execPath, [launcher, 'catalog', 'overview', '--max-entries', '1'], root),
    );
    assert.ok(overview.overview.length <= 4096);
    assert.match(overview.overview, /additional packages omitted/u);
    const mcp = spawnSync(process.execPath, [launcher, 'mcp', 'serve'], {
        cwd: root,
        env: environment,
        encoding: 'utf8',
        timeout: 30000,
        input:
            [
                { jsonrpc: '2.0', id: 1, method: 'initialize' },
                { jsonrpc: '2.0', method: 'notifications/initialized' },
                {
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'tools/call',
                    params: {
                        name: 'skill_catalog_search',
                        arguments: { query: 'skill-authoring' },
                    },
                },
                {
                    jsonrpc: '2.0',
                    id: 3,
                    method: 'tools/call',
                    params: {
                        name: 'skill_resource_read',
                        arguments: { skill: 'skill-authoring' },
                    },
                },
                {
                    jsonrpc: '2.0',
                    id: 4,
                    method: 'tools/call',
                    params: { name: 'skill_read_rankings' },
                },
            ]
                .map((request) => JSON.stringify(request))
                .join('\n') + '\n',
    });
    assert.equal(mcp.status, 0, mcp.stderr);
    const responses = mcp.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(responses[0].result.serverInfo.version, installedManifest.version);
    assert.equal(responses[0].result.protocolVersion, '2025-11-25');
    assert.equal(
        responses[0].result.serverInfo.version,
        responses[1].result.structuredContent.provenance.package_version,
    );
    assert.equal(responses[1].result.structuredContent.skills[0].name, 'skill-authoring');
    assert.equal(responses[2].result.structuredContent.content, resource.content);
    assert.equal(responses[3].result.structuredContent.error.code, 'storage_unavailable');
    for (const directory of [installed, root, home])
        assert.equal(existsSync(join(directory, 'skill-usage.db')), false);

    const identityDatabase = join(root, 'identity-check', 'usage.db');
    const manifestPath = join(installed, 'package.json');
    const manifestBytes = readFileSync(manifestPath);
    try {
        writeFileSync(
            manifestPath,
            JSON.stringify({ ...installedManifest, repository: { url: 'https://example.test/' } }),
        );
        const rejectedIdentity = spawnSync(
            process.execPath,
            [launcher, 'mcp', 'serve', '--db', identityDatabase],
            {
                cwd: root,
                env: environment,
                encoding: 'utf8',
                timeout: 30000,
                input:
                    [
                        { jsonrpc: '2.0', id: 1, method: 'initialize' },
                        { jsonrpc: '2.0', method: 'notifications/initialized' },
                        {
                            jsonrpc: '2.0',
                            id: 2,
                            method: 'tools/call',
                            params: {
                                name: 'skill_read_record',
                                arguments: {
                                    event_id: 'synthetic-malformed-identity',
                                    collection: 'synthetic',
                                    skill: 'skill-authoring',
                                    revision: 'sha256:synthetic',
                                    session: 'synthetic-identity-session',
                                    occurred_at: '2026-10-02T12:00:00.000Z',
                                },
                            },
                        },
                    ]
                        .map((message) => JSON.stringify(message))
                        .join('\n') + '\n',
            },
        );
        assert.ifError(rejectedIdentity.error);
        assert.notEqual(rejectedIdentity.status, 0);
        assert.equal(rejectedIdentity.stdout, '');
        assert.equal(existsSync(dirname(identityDatabase)), false);
    } finally {
        writeFileSync(manifestPath, manifestBytes);
    }

    const evidenceRoot = join(root, 'evidence');
    mkdirSync(evidenceRoot);
    const evidenceDatabase = join(evidenceRoot, 'usage.db');
    const routingDatabase = join(evidenceRoot, 'routing.db');
    const routingInput = join(evidenceRoot, 'decision.json');
    writeFileSync(
        routingInput,
        JSON.stringify({
            correlation_id: randomUUID(),
            session: randomUUID(),
            occurred_at: '2026-09-19T12:00:00.000Z',
            source_host: 'manual',
            source_adapter: 'packed-cli',
            selections: [
                { collection: 'packed', path: join(installed, '.agents/skills/skill-routing') },
                { collection: 'packed', path: join(installed, '.agents/skills/skill-evaluator') },
            ],
        }),
    );
    const collectRouting = () =>
        JSON.parse(
            run(
                process.execPath,
                [launcher, 'telemetry', 'route', '--db', routingDatabase, '--file', routingInput],
                root,
            ),
        );
    assert.equal(collectRouting().events.length, 2);
    assert.equal(collectRouting().recorded, false);
    const packedOverlap = JSON.parse(
        run(
            process.execPath,
            [
                launcher,
                'telemetry',
                'overlap',
                '--db',
                routingDatabase,
                '--from',
                period.from,
                '--until',
                period.until,
            ],
            root,
        ),
    );
    assert.equal(packedOverlap.rows[0].joint_decisions, 1);
    assert.equal(packedOverlap.rows[0].union_decisions, 1);
    assert.equal(packedOverlap.rows[0].overlap.rate, 1);
    const evidenceWrite = (operation, event) => {
        const input = join(evidenceRoot, 'event.json');
        writeFileSync(input, JSON.stringify(event));
        return JSON.parse(
            run(
                process.execPath,
                [launcher, 'telemetry', operation, '--db', evidenceDatabase, '--file', input],
                root,
            ),
        );
    };
    const route = lifecycle('skill.routed', { occurred_at: '2026-09-18T00:00:00.000Z' });
    const observation = evidenceCatalog([member(), member('unrouted')], {
        occurred_at: period.from,
    });
    assert.equal(evidenceWrite('catalog-observe', observation).added, 2);
    assert.equal(evidenceWrite('record', route).recorded, true);
    assert.equal(evidenceWrite('record', route).recorded, false);
    evidenceWrite('record', follow(route, 'skill.activated', '2026-09-19T00:00:00.000Z'));
    evidenceWrite('record', follow(route, 'skill.completed', '2026-09-20T00:00:00.000Z'));

    const queryPairs = [
        ['lifecycle', 'skill_lifecycle_metrics'],
        ['overlap', 'skill_routing_overlap'],
        ['inactivity', 'skill_catalog_inactivity'],
        ['catalog-history', 'skill_catalog_history'],
    ];
    const cliEvidence = queryPairs.map(([operation]) =>
        JSON.parse(
            run(
                process.execPath,
                [
                    launcher,
                    'telemetry',
                    operation,
                    '--db',
                    evidenceDatabase,
                    '--from',
                    period.from,
                    '--until',
                    period.until,
                ],
                root,
            ),
        ),
    );
    assert.deepEqual(cliEvidence[0].rows[0].completion_rate, {
        numerator: 1,
        denominator: 1,
        rate: 1,
    });
    assert.deepEqual(
        cliEvidence[2].rows.map((row) => row.skill),
        ['unrouted'],
    );
    const evidenceBefore = readFileSync(evidenceDatabase);
    const evidenceMcp = spawnSync(
        process.execPath,
        [launcher, 'mcp', 'serve', '--db', evidenceDatabase],
        {
            cwd: root,
            env: environment,
            encoding: 'utf8',
            timeout: 30000,
            input:
                [
                    { jsonrpc: '2.0', id: 1, method: 'initialize' },
                    { jsonrpc: '2.0', method: 'notifications/initialized' },
                    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
                    ...queryPairs.map(([, name], index) => ({
                        jsonrpc: '2.0',
                        id: index + 3,
                        method: 'tools/call',
                        params: { name, arguments: period },
                    })),
                    {
                        jsonrpc: '2.0',
                        id: 7,
                        method: 'tools/call',
                        params: { name: 'skill_read_rankings' },
                    },
                ]
                    .map((request) => JSON.stringify(request))
                    .join('\n') + '\n',
        },
    );
    assert.equal(evidenceMcp.status, 0, evidenceMcp.stderr);
    const evidenceResponses = evidenceMcp.stdout.trim().split('\n').map(JSON.parse);
    const toolNames = evidenceResponses[1].result.tools.map((tool) => tool.name);
    for (const name of [
        'skill_lifecycle_record',
        'skill_catalog_observe',
        ...queryPairs.map(([, name]) => name),
    ])
        assert.ok(toolNames.includes(name), name);
    assert.deepEqual(
        evidenceResponses.slice(2, 6).map((response) => response.result.structuredContent),
        cliEvidence,
    );
    assert.deepEqual(evidenceResponses[6].result.structuredContent.rows, []);
    assert.deepEqual(readFileSync(evidenceDatabase), evidenceBefore);

    const maintenanceRoot = join(root, 'maintenance-collection');
    const maintenanceSkills = join(maintenanceRoot, '.agents/skills');
    mkdirSync(maintenanceSkills, { recursive: true });
    cpSync(
        join(installed, '.agents/skills/skills-catalog'),
        join(maintenanceSkills, 'skills-catalog'),
        { recursive: true },
    );
    const maintenanceCall = (operation, flags = []) =>
        JSON.parse(
            run(
                process.execPath,
                [
                    launcher,
                    'collection',
                    operation,
                    '--collection',
                    maintenanceRoot,
                    '--layout',
                    'repository',
                    ...flags,
                ],
                root,
            ),
        );
    const audit = maintenanceCall('audit');
    assert.equal(audit.catalog.status, 'missing');
    assert.equal(audit.coverage.complete, true);
    const auditFile = join(root, 'maintenance-audit.json');
    writeFileSync(auditFile, JSON.stringify(audit));
    const maintenancePlan = maintenanceCall('plan', ['--audit', auditFile]);
    const planFile = join(root, 'maintenance-plan.json');
    writeFileSync(planFile, JSON.stringify(maintenancePlan));
    assert.equal(maintenanceCall('evolve', ['--plan', planFile]).status, 'preview');
    assert.equal(existsSync(join(maintenanceRoot, 'skills-catalog.json')), false);
    const maintained = maintenanceCall('evolve', [
        '--plan',
        planFile,
        '--apply',
        '--snapshot-store',
        join(root, 'maintenance-recovery'),
    ]);
    assert.equal(maintained.status, 'applied');
    assert.equal(maintained.verification.preimage, 'passed');
    assert.equal(existsSync(join(maintained.snapshot, 'maintenance-result.json')), true);
    assert.equal(maintenanceCall('audit').catalog.status, 'current');

    // Exercise the installed guide itself, not a checkout-only approximation.
    const onboardingRoot = join(root, 'onboarding-workspace');
    mkdirSync(onboardingRoot);
    const installedBefore = treeBytes(installed);
    const homeBefore = treeBytes(home);
    const guide = JSON.parse(run(process.execPath, [launcher, 'skills', 'onboarding'], root));
    assert.equal(guide.guide_version, 'onboarding-v1');
    assert.equal(guide.fixture.synthetic, true);
    for (const file of guide.fixture.files) {
        const target = resolve(onboardingRoot, file.path);
        assert.ok(target.startsWith(onboardingRoot + sep));
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.content, { flag: 'wx' });
    }
    const expand = (value) =>
        value.replaceAll('<installed-root>', installed).replaceAll('<workspace>', onboardingRoot);
    const observedStages = [];
    for (const section of guide.sections) {
        if (section.id === 'bump') {
            writeFileSync(
                join(onboardingRoot, 'comparison.json'),
                JSON.stringify({
                    schema_version: 1,
                    before: JSON.parse(readFileSync(join(onboardingRoot, 'before.json'))),
                    after: JSON.parse(readFileSync(join(onboardingRoot, 'after.json'))),
                    assessment: null,
                }),
            );
        }
        for (const command of section.commands) {
            if (command.effect === 'prepared_ci_only') continue;
            assert.equal(command.argv[0], 'node');
            const output = run(process.execPath, command.argv.slice(1).map(expand), home);
            const result = JSON.parse(output);
            if (command.stdout_file) writeFileSync(expand(command.stdout_file), output);
            if (section.id === 'evolve') assert.equal(result.status, 'applied');
            if (section.id === 'bump') {
                assert.equal(result.recommendation, 'undetermined');
                assert.equal(result.changes[0].key, 'skills-catalog.json');
                assert.ok(result.insufficiencies.includes('candidate_official_not_passed'));
            }
        }
        observedStages.push(section.id);
    }
    assert.deepEqual(observedStages, [
        'inspect',
        'snapshot',
        'audit',
        'plan',
        'evolve',
        'verify',
        'bump',
    ]);
    const examples = guide.examples.map((example) => {
        assert.equal(example.synthetic, true);
        const request = join(onboardingRoot, `${example.name}.json`);
        writeFileSync(request, JSON.stringify(example.request));
        const result = JSON.parse(
            run(process.execPath, [launcher, 'skills', 'report', 'bump', '--file', request], home),
        );
        assert.equal(result.recommendation, example.name);
        return result;
    });
    const unusedDatabase = join(onboardingRoot, 'never-created.db');
    const onboardingMcp = spawnSync(
        process.execPath,
        [launcher, 'mcp', 'serve', '--db', unusedDatabase],
        {
            cwd: home,
            env: environment,
            encoding: 'utf8',
            timeout: 30000,
            input:
                [
                    { jsonrpc: '2.0', id: 1, method: 'initialize' },
                    { jsonrpc: '2.0', method: 'notifications/initialized' },
                    {
                        jsonrpc: '2.0',
                        id: 2,
                        method: 'tools/call',
                        params: { name: 'skill_onboarding', arguments: {} },
                    },
                    ...guide.examples.map((example, index) => ({
                        jsonrpc: '2.0',
                        id: index + 3,
                        method: 'tools/call',
                        params: { name: 'skill_bump_report', arguments: example.request },
                    })),
                ]
                    .map((request) => JSON.stringify(request))
                    .join('\n') + '\n',
        },
    );
    assert.equal(onboardingMcp.status, 0, onboardingMcp.stderr);
    const onboardingResponses = onboardingMcp.stdout.trim().split('\n').map(JSON.parse);
    assert.deepEqual(onboardingResponses[1].result.structuredContent, guide);
    assert.deepEqual(
        onboardingResponses.slice(2).map((item) => item.result.structuredContent),
        examples,
    );
    assert.equal(existsSync(unusedDatabase), false);
    assert.deepEqual(treeBytes(installed), installedBefore);
    assert.deepEqual(treeBytes(home), homeBefore);

    const plugin = join(root, 'i9-skills');
    const preparation = JSON.parse(
        run(process.execPath, [launcher, 'plugin', 'prepare', '--output', plugin, '--write'], root),
    );
    assert.equal(preparation.packages, sourceCatalog.skills.length);
    assert.equal(preparation.written, true);
    for (const skill of sourceCatalog.skills) {
        assert.deepEqual(
            readFileSync(join(plugin, 'skills', skill.name, 'SKILL.md')),
            readFileSync(join(installed, skill.path, 'SKILL.md')),
        );
    }
    assert.equal(existsSync(join(plugin, 'AGENTS.md')), false);
    assert.equal(existsSync(join(plugin, 'src')), false);
    assert.equal(existsSync(join(plugin, '.agents')), false);
    assert.equal(existsSync(join(root, '.agents/plugins/marketplace.json')), false);

    // A retained panel plugin must survive moving the artifact and losing the
    // source npm installation. No checkout path or hoisted YAML may be needed.
    const panelParent = join(root, 'panel staging');
    mkdirSync(panelParent);
    const panelOutput = join(panelParent, 'i9-skills');
    const retainedPanel = join(root, 'relocated panel');
    const panelEvidence = join(root, 'panel-evidence.db');
    const evidence = new SkillReadRepository(panelEvidence);
    try {
        evidence.record({
            collection: 'fixture',
            skill: 'example-skill',
            revision: 'unknown',
            session: 'test',
            event_id: 'test',
            occurred_at: '2026-10-01T12:00:00.000Z',
        });
    } finally {
        evidence.close();
    }
    const beforeQuery = readFileSync(panelEvidence);
    const preparedPanel = JSON.parse(
        run(
            process.execPath,
            [
                launcher,
                'plugin',
                'prepare',
                '--output',
                panelOutput,
                '--panel-collection',
                panel.collection,
                '--panel-state',
                panel.state,
                '--panel-global-collection',
                globalPanel,
                '--panel-global-write',
                '--panel-evidence-db',
                panelEvidence,
                '--write',
            ],
            root,
        ),
    );
    assert.equal(preparedPanel.profile, 'local-panel');
    assert.equal(preparedPanel.evidence_read_only, true);
    assert.equal(preparedPanel.submission_eligibility, 'organization_allowlisting_unverified');
    const localManifest = JSON.parse(readFileSync(join(panelOutput, 'plugin.json')));
    assert.equal(localManifest.extensions['com.openai'].requires_local_executor, true);
    const localCompatibility = JSON.parse(
        readFileSync(join(panelOutput, '.codex-plugin/plugin.json')),
    );
    assert.equal(localCompatibility.mcpServers, './mcp.json');
    const retainedConfig = JSON.parse(readFileSync(join(panelOutput, 'mcp.json'))).mcpServers[
        'i9-skills'
    ];
    assert(!JSON.stringify(retainedConfig).includes(installed));
    assert(retainedConfig.args.includes('--panel-global-write'));
    assert.equal(existsSync(join(panelOutput, 'runtime/node_modules/yaml/LICENSE')), true);
    assert.equal(existsSync(join(panelOutput, 'runtime/src')), false);
    renameSync(panelOutput, retainedPanel);
    const parkedInstallation = installed + '-unavailable';
    renameSync(installed, parkedInstallation);
    try {
        const expanded = retainedConfig.args.map((value) =>
            value.replaceAll('${PLUGIN_ROOT}', retainedPanel),
        );
        const response = spawnSync(process.execPath, expanded, {
            cwd: retainedPanel,
            env: environment,
            encoding: 'utf8',
            timeout: 10000,
            input:
                [
                    ...panelFrames,
                    {
                        jsonrpc: '2.0',
                        id: 6,
                        method: 'tools/call',
                        params: {
                            name: 'skill_panel_evidence',
                            arguments: {
                                skill: 'example-skill',
                                base_sha256: panel.inspect().package_sha256,
                                collection: 'fixture',
                                from: '2026-10-01T00:00:00.000Z',
                                until: '2026-10-02T00:00:00.000Z',
                            },
                        },
                    },
                ]
                    .map(JSON.stringify)
                    .join('\n') + '\n',
        });
        assert.equal(response.status, 0, response.stderr);
        const replies = response.stdout.trim().split('\n').map(JSON.parse);
        const panelTools = replies.find((reply) => reply.id === 2).result.tools;
        assert.equal(panelTools.length, 11);
        assert.deepEqual(
            panelTools.find((tool) => tool.name === 'skill_panel_evidence')._meta.ui.visibility,
            ['app'],
        );
        assert.equal(
            replies.find((reply) => reply.id === 5).result.structuredContent.evidence_enabled,
            true,
        );
        assert.equal(replies.find((reply) => reply.id === 6).result.structuredContent.reads, 1);
        assert.deepEqual(readFileSync(panelEvidence), beforeQuery);
        assert.deepEqual(
            panelTools.find((tool) => tool.name === 'skill_panel_reject')._meta.ui.visibility,
            ['app'],
        );
        assert.equal(
            replies.find((reply) => reply.id === 3).result.contents[0].text,
            readFileSync(join(retainedPanel, 'runtime/assets/skill-panel.html'), 'utf8'),
        );
        const eligible = replies
            .find((reply) => reply.id === 5)
            .result.structuredContent.skills.find((row) => row.source === 'global');
        assert.equal(eligible.read_only, false);
        const exercise = `
            import assert from 'node:assert/strict';
            import fs from 'node:fs';
            import { SkillPanelConfiguration } from ${JSON.stringify(pathToFileURL(join(retainedPanel, 'runtime/dist/config/SkillPanelConfiguration.js')).href)};
            import { SkillPanelService } from ${JSON.stringify(pathToFileURL(join(retainedPanel, 'runtime/dist/service/SkillPanelService.js')).href)};
            const service = new SkillPanelService(new SkillPanelConfiguration(${JSON.stringify(panel.collection)},${JSON.stringify(panel.state)},${JSON.stringify(globalPanel)},true));
            const target = service.open({}).skills.find(row => row.source === 'global');
            const before = service.inspect({skill:target.skill});
            const after = before.text + '\\nPreserve evidence for the selected input.\\n';
            const proposal = service.propose({skill:target.skill,base_sha256:before.package_sha256,after,rationale:'Improve the synthetic global workflow.'});
            const approval = {action:'apply',proposal_id:proposal.proposal_id,base_sha256:proposal.base_sha256,candidate_sha256:proposal.candidate_sha256,approved:true};
            assert.throws(() => service.apply({...approval,approved:false}));
            assert.equal(service.inspect({skill:target.skill}).text,before.text);
            const applied = service.apply(approval);
            assert.equal(service.inspect({skill:target.skill}).text,after);
            assert.throws(() => service.recover({...approval,action:'recover',approved:false}));
            const recovered = service.recover({...approval,action:'recover'});
            assert.equal(service.inspect({skill:target.skill}).package_sha256,before.package_sha256);
            console.log(JSON.stringify({applied:applied.status,recovered:recovered.status,restored:true}));
        `;
        assert.deepEqual(
            JSON.parse(
                run(process.execPath, ['--input-type=module', '-e', exercise], retainedPanel),
            ),
            { applied: 'applied', recovered: 'recovered', restored: true },
        );
    } finally {
        renameSync(parkedInstallation, installed);
    }

    // npx/node_modules remain valid MCP consumers, but persistent observers need
    // a separately selected, read-only runtime with its own dependency closure.
    runtimeModes(installed, true);
    const hoistedSettings = join(root, 'hoisted-observer-settings.json');
    const hoistedObserver = spawnSync(
        process.execPath,
        [
            launcher,
            'hook',
            'telemetry-enable',
            '--host',
            'claude',
            '--file',
            hoistedSettings,
            '--collection',
            `selected=${join(installed, '.agents/skills')}`,
            '--db',
            join(root, 'hoisted-observer-evidence.db'),
        ],
        { cwd: root, env: environment, encoding: 'utf8', timeout: 30000 },
    );
    runtimeModes(installed, false);
    assert.notEqual(hoistedObserver.status, 0);
    assert.equal(existsSync(hoistedSettings), false);
    assert.equal(existsSync(hoistedSettings + '.i9-skills.json'), false);
    assert.equal(existsSync(join(root, 'hoisted-observer-evidence.db')), false);

    retainedRuntime = join(root, 'retained-observer');
    cpSync(installed, retainedRuntime, { recursive: true });
    for (const source of [...new Set(dependencies)]) {
        const target = join(retainedRuntime, 'node_modules', relative(sourceModules, source));
        mkdirSync(dirname(target), { recursive: true });
        cpSync(source, target, { recursive: true });
    }
    runtimeModes(retainedRuntime, true);
    const retainedLauncher = join(retainedRuntime, 'bin/index.mjs');
    const settings = join(root, 'observer-settings.json');
    const observerDatabase = join(root, 'observer-evidence.db');
    const observerSelection = [
        'hook',
        'telemetry-enable',
        '--host',
        'claude',
        '--file',
        settings,
        '--collection',
        `selected=${join(installed, '.agents/skills')}`,
        '--db',
        observerDatabase,
    ];
    const preview = JSON.parse(
        run(process.execPath, [retainedLauncher, ...observerSelection], root),
    );
    assert.match(preview.registration_digest, /^[a-f0-9]{64}$/u);
    assert.equal(preview.runtime_identity.inventory.root, retainedRuntime);
    assert.equal(existsSync(settings), false);
    assert.equal(existsSync(observerDatabase), false);
    const enabled = JSON.parse(
        run(
            process.execPath,
            [
                retainedLauncher,
                ...observerSelection,
                '--write',
                '--reviewed-registration',
                preview.registration_digest,
            ],
            root,
        ),
    );
    assert.equal(enabled.enabled, true);
    const status = JSON.parse(
        run(
            process.execPath,
            [retainedLauncher, 'hook', 'telemetry-status', '--host', 'claude', '--file', settings],
            root,
        ),
    );
    assert.equal(status.runtime_available, true);
    const disabled = JSON.parse(
        run(
            process.execPath,
            [
                retainedLauncher,
                'hook',
                'telemetry-disable',
                '--host',
                'claude',
                '--file',
                settings,
                '--write',
            ],
            root,
        ),
    );
    assert.equal(disabled.enabled, false);
    assert.equal(existsSync(observerDatabase), false);
});
