// SPDX-License-Identifier: Apache-2.0
import { Command, Flags } from '@oclif/core';
import { CollectionCatalogService } from '../../service/CollectionCatalogService.ts';
import type { CollectionCatalogInput } from '../../repository/CollectionCatalogRepository.ts';
import { CatalogSourceConfiguration } from '../../config/CatalogSourceConfiguration.ts';
import type { CatalogSourceFlags } from '../../config/CatalogSourceConfiguration.ts';

export const catalogSourceFlags = {
    'allow-package-link-root': Flags.string({
        description: 'Trusted direct package owner, global layout only. Repeat for each root.',
        multiple: true,
    }),
    'expect-link-set-sha256': Flags.string({
        description: 'Pin reviewed package link names under one physical owner root.',
    }),
    'allow-entrypoint': Flags.string({
        description: 'Exact absolute owner SKILL.md for a global file link. Repeat per file.',
        multiple: true,
    }),
};

export const catalogFlags = {
    ...catalogSourceFlags,
    collection: Flags.string({
        description: 'Explicit collection root; no home default.',
        required: true,
    }),
    layout: Flags.string({
        description: 'Directory convention to inspect.',
        options: ['repository', 'global'],
        required: true,
    }),
};

export function catalogInput(
    flags: CatalogSourceFlags & {
        collection: string;
        layout: string;
    },
): CollectionCatalogInput {
    return {
        collection: flags.collection,
        layout: flags.layout as CollectionCatalogInput['layout'],
        ...CatalogSourceConfiguration.permissions(flags),
    };
}

export default class CatalogInspectCommand extends Command {
    static description =
        'Inspect a valid collection manifest as JSON without testing freshness or writing.';
    static flags = catalogFlags;
    static examples = ['<%= config.bin %> catalog inspect --collection . --layout repository'];

    async run(): Promise<void> {
        const { flags } = await this.parse(CatalogInspectCommand);
        this.log(
            JSON.stringify(new CollectionCatalogService().run('inspect', catalogInput(flags))),
        );
    }
}
