// SPDX-License-Identifier: Apache-2.0
import type { CollectionCatalogInput } from '../repository/CollectionCatalogRepository.ts';
import { AgentStateConfiguration } from './AgentStateConfiguration.ts';

export type CatalogSourceFlags = {
    'allow-package-link-root'?: string[];
    'expect-link-set-sha256'?: string;
    'allow-entrypoint'?: string[];
    'checked-global-catalog'?: string;
};

/** Only trusted command arguments select a catalog. Never read permissions from event data. */
export class CatalogSourceConfiguration {
    static permissions(flags: CatalogSourceFlags) {
        return {
            allowPackageLinkRoots: flags['allow-package-link-root'] ?? [],
            expectedLinkSet: flags['expect-link-set-sha256'],
            allowEntrypoints: flags['allow-entrypoint'] ?? [],
        };
    }

    static checked(flags: CatalogSourceFlags): CollectionCatalogInput | undefined {
        const collection = flags['checked-global-catalog'];
        const permissions = this.permissions(flags);
        if (collection === undefined) {
            if (
                permissions.allowPackageLinkRoots.length ||
                permissions.allowEntrypoints.length ||
                permissions.expectedLinkSet !== undefined
            )
                throw new Error('Catalog permissions require --checked-global-catalog.');
            return;
        }
        if (AgentStateConfiguration.absolute(collection) !== collection)
            throw new Error('Use an absolute normalized global collection root.');
        if (permissions.allowPackageLinkRoots.length && !permissions.expectedLinkSet)
            throw new Error('Checked context requires --expect-link-set-sha256 for package links.');
        return { collection, layout: 'global', ...permissions };
    }
}
