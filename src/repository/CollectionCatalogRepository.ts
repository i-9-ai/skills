// SPDX-License-Identifier: Apache-2.0
import {
    checkCatalog,
    inspectCatalog,
    syncCatalog,
    readCheckedCatalog,
} from '../../.agents/skills/skills-catalog/scripts/catalog_tools.mjs';
import { SafeRoot } from '../../.agents/skills/skill-authoring/scripts/lib/filesystem.mjs';

export type CollectionCatalogEntry = {
    name: string;
    path: string;
    description: string;
    tags: string[];
};
export type CollectionCatalogData = { schema_version: 1; skills: CollectionCatalogEntry[] };

export type CollectionCatalogInput = {
    collection: string;
    layout: 'repository' | 'global';
    allowPackageLinkRoots?: string[];
    dryRun?: boolean;
    allowEntrypoints?: string[];
    expectedLinkSet?: string;
};

/** Reuses the detached package's bounded filesystem contract. */
export class CollectionCatalogRepository {
    /** Return checked manifest bytes; never regenerate or write during a read. */
    read(input: CollectionCatalogInput): {
        value: CollectionCatalogData;
        bytes: Buffer;
        packagePaths: Map<string, string>;
    } {
        const root = new SafeRoot(input.collection);
        try {
            const snapshot = root.inspect('skills-catalog.json');
            const { value, bytes, packagePaths } = readCheckedCatalog(input.collection, input);
            root.verifySnapshot(snapshot);
            if (!bytes || !bytes.equals(root.readBytes('skills-catalog.json', 1_048_576))) {
                throw new Error('Catalog changed during inspection');
            }
            return { value: value as CollectionCatalogData, bytes, packagePaths };
        } finally {
            root.close();
        }
    }

    inspect(input: CollectionCatalogInput) {
        return inspectCatalog(input.collection, input);
    }

    check(input: CollectionCatalogInput) {
        return checkCatalog(input.collection, input);
    }

    sync(input: CollectionCatalogInput) {
        return syncCatalog(input.collection, input);
    }
}
