// SPDX-License-Identifier: Apache-2.0
import {
    constants,
    closeSync,
    fstatSync,
    lstatSync,
    openSync,
    opendirSync,
    readSync,
    realpathSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { CollectionCatalogRepository } from './CollectionCatalogRepository.ts';
import type { CollectionCatalogInput } from './CollectionCatalogRepository.ts';
import { YamlFrontmatterValidator } from '../validator/YamlFrontmatterValidator.ts';

export type SkillSummary = {
    name: string;
    description: string;
    canonicalPath: string;
    sources: string[];
};

export type Discovery = {
    skills: SkillSummary[];
    warnings: string[];
    sources?: string[];
    globalCatalogUnavailable?: boolean;
};
export type CollectionSource = {
    directory: string;
    label: string;
    followPackageLinks?: boolean;
    maxDepth?: number;
};

const MAX_FILE_BYTES = 131_072;
const MAX_ENTRIES = 4096;
const MAX_PACKAGES = 1024;
const MAX_DEPTH = 8;

/** Read metadata only. Never run scripts or write catalogs during discovery. */
export class SkillDiscoveryRepository {
    private readonly metadata: Pick<YamlFrontmatterValidator, 'parse'>;

    constructor(
        metadata: Pick<YamlFrontmatterValidator, 'parse'> = new YamlFrontmatterValidator(),
    ) {
        this.metadata = metadata;
    }

    read(sources: CollectionSource[], checkedGlobal?: CollectionCatalogInput): Discovery {
        const skills = new Map<string, SkillSummary>();
        const warnings: string[] = [];

        const excluded = new Set<string>();
        if (checkedGlobal) {
            for (const directory of [
                join(checkedGlobal.collection, 'skills'),
                ...(checkedGlobal.allowPackageLinkRoots ?? []),
                ...(checkedGlobal.allowEntrypoints ?? []).map((file) => dirname(file)),
            ]) {
                excluded.add(resolve(directory));
                try {
                    excluded.add(realpathSync.native(directory));
                } catch {
                    // Missing approved paths are reported by the checked reader.
                }
            }
        }
        const selected = checkedGlobal ? sources.filter((s) => s.label !== 'global') : sources;
        const labels = new Set(selected.map((source) => source.label));
        for (const source of selected) {
            try {
                this.readSource(source, skills, warnings, excluded);
            } catch {
                warnings.push(
                    `${source.label}: discovery incomplete; directory unavailable or limit reached.`,
                );
            }
        }

        // Apply the independent catalog byte budget after scanning other origins.
        // Never retry a rejected catalog with the more permissive directory scanner.
        let globalCatalogUnavailable = false;
        if (checkedGlobal) {
            try {
                const { value, packagePaths } = new CollectionCatalogRepository().read(
                    checkedGlobal,
                );
                for (const { name, description, path } of value.skills) {
                    const canonicalPath = packagePaths.get(path)!;
                    const existing = skills.get(canonicalPath);
                    if (existing) existing.sources.push('global');
                    else
                        skills.set(canonicalPath, {
                            name,
                            description,
                            canonicalPath,
                            sources: ['global'],
                        });
                }
                labels.add('global');
            } catch {
                warnings.push('Checked global catalog unavailable or stale.');
                globalCatalogUnavailable = true;
            }
        }
        return {
            ...(globalCatalogUnavailable ? { globalCatalogUnavailable } : {}),
            skills: [...skills.values()].sort(
                (left, right) =>
                    left.name.localeCompare(right.name, 'en') ||
                    left.sources[0].localeCompare(right.sources[0], 'en') ||
                    this.comparePath(left.canonicalPath, right.canonicalPath),
            ),
            warnings,
            sources: [...labels],
        };
    }

    private excluded(directory: string, roots: Set<string>): boolean {
        if (roots.size === 0) return false;
        for (;;) {
            if (roots.has(directory)) return true;
            const parent = dirname(directory);
            if (parent === directory) return false;
            directory = parent;
        }
    }

    private comparePath(left: string, right: string): number {
        if (left === right) return 0;
        return left < right ? -1 : 1;
    }

    private readSource(
        source: CollectionSource,
        skills: Map<string, SkillSummary>,
        warnings: string[],
        excluded: Set<string>,
    ): void {
        // Match the checked root's physical casing even on case-insensitive volumes.
        const canonicalize = excluded.size ? realpathSync.native : realpathSync;
        let root: string;

        try {
            root = canonicalize(source.directory);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw error;
        }

        if (this.excluded(root, excluded)) return;
        const pending = [{ directory: root, depth: 0 }];
        const visited = new Set<string>();
        let entries = 0;

        while (pending.length > 0) {
            const item = pending.pop()!;
            if (visited.has(item.directory)) continue;
            visited.add(item.directory);

            const directory = opendirSync(item.directory);

            try {
                let entry;

                while ((entry = directory.readSync()) !== null) {
                    entries += 1;
                    if (entries > MAX_ENTRIES || skills.size >= MAX_PACKAGES)
                        throw new Error('Discovery limit');
                    if (entry.name.startsWith('.')) continue;
                    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
                    if (entry.isSymbolicLink() && source.followPackageLinks === false) {
                        warnings.push(
                            `${source.label}: skipped a package link outside the direct-package pilot.`,
                        );
                        continue;
                    }

                    const candidate = join(item.directory, entry.name);
                    let canonical: string;

                    try {
                        canonical = canonicalize(candidate);
                    } catch {
                        warnings.push(`${source.label}: skipped a broken package link.`);
                        continue;
                    }

                    if (this.excluded(canonical, excluded)) continue;
                    if (!lstatSync(canonical).isDirectory()) continue;
                    if (canonical.split(sep).includes('.system')) continue;

                    const existing = skills.get(canonical);
                    if (existing) {
                        if (!existing.sources.includes(source.label))
                            existing.sources.push(source.label);
                        continue;
                    }

                    const summary = this.readSummary(canonical, source.label, warnings);
                    if (summary) {
                        skills.set(canonical, summary);
                        continue;
                    }

                    // Follow explicit package links, but never traverse a linked namespace.
                    if (entry.isSymbolicLink()) continue;
                    if (item.depth >= (source.maxDepth ?? MAX_DEPTH)) {
                        const warning = `${source.label}: discovery incomplete; directory depth limit reached.`;
                        if (!warnings.includes(warning)) warnings.push(warning);
                        continue;
                    }
                    pending.push({ directory: canonical, depth: item.depth + 1 });
                }
            } finally {
                directory.closeSync();
            }
        }
    }

    private readSummary(
        directory: string,
        source: string,
        warnings: string[],
    ): SkillSummary | undefined {
        const filename = join(directory, 'SKILL.md');
        let descriptor: number | undefined;

        try {
            descriptor = openSync(
                filename,
                constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
            );
            const before = fstatSync(descriptor);
            if (!before.isFile() || before.nlink !== 1 || before.size > MAX_FILE_BYTES)
                throw new Error('Unsafe entrypoint');

            const bytes = Buffer.alloc(before.size + 1);
            let length = 0;

            while (length < bytes.length) {
                const count = readSync(descriptor, bytes, length, bytes.length - length, length);
                if (count === 0) break;
                length += count;
            }

            const after = fstatSync(descriptor);
            if (
                length !== before.size ||
                before.size !== after.size ||
                before.mtimeMs !== after.mtimeMs ||
                before.ctimeMs !== after.ctimeMs
            )
                throw new Error('Changed entrypoint');

            const text = new TextDecoder('utf-8', { fatal: true }).decode(
                bytes.subarray(0, length),
            );
            const metadata = this.metadata.parse(text) as Record<string, unknown> | null;
            if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
                throw new Error('Invalid summary');
            if (typeof metadata.name !== 'string' || typeof metadata.description !== 'string')
                throw new Error('Missing summary');
            const name = metadata.name;
            const description = metadata.description;

            if (
                !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name) ||
                name.length > 64 ||
                !description.trim() ||
                description.length > 4096
            )
                throw new Error('Invalid summary');

            return { name, description, canonicalPath: directory, sources: [source] };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                warnings.push(`${source}: skipped an unreadable or unsupported SKILL.md.`);
            }
            return undefined;
        } finally {
            if (descriptor !== undefined) closeSync(descriptor);
        }
    }
}
