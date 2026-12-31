// SPDX-License-Identifier: Apache-2.0
import { Command, Flags } from '@oclif/core';
import { AgentStateConfiguration } from '../../config/AgentStateConfiguration.ts';
import { catalogSourceFlags } from '../catalog/CatalogInspectCommand.ts';
import { CatalogSourceConfiguration } from '../../config/CatalogSourceConfiguration.ts';
import type { CatalogSourceFlags } from '../../config/CatalogSourceConfiguration.ts';
import { ProjectConfiguration } from '../../config/ProjectConfiguration.ts';
import { AvailableSkillsService } from '../../service/AvailableSkillsService.ts';

export default class AvailableSkillsCommand extends Command {
    static description =
        'Discover installed project and global skills without activating or installing them.';

    static examples = [
        '<%= config.bin %> context available-skills',
        '<%= config.bin %> context available-skills --project ./example-project --no-global',
    ];

    static flags = {
        ...catalogSourceFlags,
        'checked-global-catalog': Flags.string({
            description:
                'Use a fresh global manifest from this absolute collection root instead of scanning global packages.',
            exclusive: ['global-root'],
        }),
        project: Flags.string({ description: 'Project root containing .agents/skills.' }),
        global: Flags.boolean({
            description: 'Include the global .agents/skills collection.',
            default: true,
            allowNo: true,
        }),
        'global-root': Flags.string({
            description: 'Explicit global skill directory; replaces the home default.',
        }),
        'max-entries': Flags.integer({
            description: 'Maximum displayed skills; omissions are disclosed.',
            default: 20,
            min: 1,
            max: 100,
        }),
    };

    async run(): Promise<void> {
        const { flags } = await this.parse(AvailableSkillsCommand);
        this.log(this.renderContext(flags).trimEnd());
    }

    protected renderContext(
        flags: CatalogSourceFlags & {
            project?: string;
            global: boolean;
            'global-root'?: string;
            'max-entries': number;
        },
    ): string {
        const checkedGlobal = CatalogSourceConfiguration.checked(flags);
        if (checkedGlobal && !flags.global)
            throw new Error('Checked global context conflicts with --no-global.');
        const globalRoot =
            flags.global && !checkedGlobal
                ? (flags['global-root'] ?? new AgentStateConfiguration().skills())
                : undefined;

        return new AvailableSkillsService().renderAvailableSkills({
            project: new ProjectConfiguration({ root: flags.project }),
            globalRoot,
            checkedGlobal,
            maxEntries: flags['max-entries'],
        });
    }
}
