// SPDX-License-Identifier: Apache-2.0
import { parseArgs } from 'node:util';
import { CatalogSourceConfiguration } from './CatalogSourceConfiguration.ts';
import { join, resolve } from 'node:path';
import { AgentStateConfiguration } from './AgentStateConfiguration.ts';
import { fileURLToPath } from 'node:url';
import { PluginDataConfiguration } from './PluginDataConfiguration.ts';
import type { CollectionSource } from '../repository/SkillDiscoveryRepository.ts';

export type PluginHookHost = 'codex' | 'claude' | 'gemini' | 'copilot';

/** Resolves installed resources separately from caller and host-owned data. */
export class PluginHookConfiguration {
    readonly host: PluginHookHost;
    readonly pluginRoot: string;
    readonly maxEntries = 24;
    readonly maxContextCharacters = 4096;
    readonly maxOutputBytes = 16_384;
    private readonly environment: NodeJS.ProcessEnv;

    constructor(
        host: PluginHookHost,
        environment: NodeJS.ProcessEnv = process.env,
        pluginRoot = fileURLToPath(new URL('../../', import.meta.url)),
    ) {
        if (!['codex', 'claude', 'gemini', 'copilot'].includes(host))
            throw new Error('Unsupported plugin hook host');
        this.host = host;
        this.environment = environment;
        this.pluginRoot = resolve(pluginRoot);
    }

    static parse(args: string[]) {
        const { values, tokens } = parseArgs({
            args,
            tokens: true,
            options: {
                host: { type: 'string' },
                event: { type: 'string' },
                'checked-global-catalog': { type: 'string' },
                'allow-entrypoint': { type: 'string', multiple: true },
                'allow-package-link-root': { type: 'string', multiple: true },
                'expect-link-set-sha256': { type: 'string' },
            },
        });
        if (!values.host) throw new Error('Select one plugin hook host');
        const seen = new Set<string>();
        for (const token of tokens) {
            if (token.kind !== 'option') throw new Error('Unexpected plugin hook argument');
            if (['allow-entrypoint', 'allow-package-link-root'].includes(token.name)) continue;
            if (seen.has(token.name)) throw new Error('Duplicate plugin hook argument');
            seen.add(token.name);
        }
        if (
            values.event !== undefined &&
            (values.host !== 'copilot' ||
                !['sessionStart', 'preToolUse', 'postToolUse'].includes(values.event))
        )
            throw new Error('Unsupported native hook event selector');
        const checked = CatalogSourceConfiguration.checked(values);
        if (checked && checked.collection !== new AgentStateConfiguration().root)
            throw new Error('Checked plugin context must use the configured agent state root.');
        return {
            configuration: new PluginHookConfiguration(values.host as PluginHookHost),
            event: values.event,
            checked,
        };
    }

    sources(callerRoot: string): CollectionSource[] {
        return [
            { directory: join(callerRoot, '.agents', 'skills'), label: 'project' },
            { directory: new AgentStateConfiguration(this.environment).skills(), label: 'global' },
            { directory: join(this.pluginRoot, '.agents', 'skills'), label: 'plugin' },
        ];
    }

    usageDatabase(): string {
        return new PluginDataConfiguration(this.environment).usageDatabase(this.host);
    }
}
