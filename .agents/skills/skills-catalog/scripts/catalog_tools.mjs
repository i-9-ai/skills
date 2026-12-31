#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const LAYOUT = new Set(['repository', 'global']);
const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_SKILL_BYTES = 256 * 1024;
// Even without separators, a 1 MiB manifest cannot contain more entries.
const MIN_ENTRY_BYTES = Buffer.byteLength('{"name":"a","path":"skills/a","description":"x","tags":[]}');
export const MAX_CATALOG_ENTRIES = Math.floor(MAX_CATALOG_BYTES / MIN_ENTRY_BYTES);
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const MAX_DIRECTORIES = 8192;
const MAX_DIRECTORY_ENTRIES = 16384;
const MAX_JSON_DEPTH = 64;

export class CatalogError extends Error {
  constructor(message) { super(message); this.name = 'CatalogError'; }
}

function requireCondition(condition, message) {
  if (!condition) throw new CatalogError(message);
}

function exactFields(value, fields, label) {
  requireCondition(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  const keys = Object.keys(value);
  requireCondition(keys.length === fields.length && fields.every(key => Object.hasOwn(value, key)),
    `${label} has missing or unexpected fields`);
  return value;
}

function validSlug(value, label, limit = 64) {
  requireCondition(typeof value === 'string' && value.length <= limit && value.trim() === value && NAME.test(value),
    `${label} must be a lowercase ASCII slug of at most ${limit} characters`);
  return value;
}

/** Bounded JSON parsing with duplicate-key detection keeps this package standalone. */
export function strictJson(bytes, { maxBytes = MAX_CATALOG_BYTES } = {}) {
  requireCondition(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array, 'JSON input must be UTF-8 bytes');
  requireCondition(bytes.byteLength <= maxBytes, 'JSON exceeds the byte limit');
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new CatalogError('invalid UTF-8 JSON'); }
  let cursor = 0;
  const whitespace = () => {
    while (cursor < source.length && /[ \t\r\n]/u.test(source[cursor])) cursor += 1;
  };
  const fail = () => { throw new CatalogError('invalid bounded JSON'); };
  function string() {
    if (source[cursor] !== '"') fail();
    const start = cursor++;
    while (cursor < source.length) {
      if (source[cursor] === '\\') { cursor += 2; continue; }
      if (source[cursor++] === '"') {
        try {
          const result = JSON.parse(source.slice(start, cursor));
          requireCondition(result.isWellFormed(), 'JSON string contains invalid Unicode');
          return result;
        } catch (error) {
          if (error instanceof CatalogError) throw error;
          fail();
        }
      }
    }
    fail();
  }
  function value(depth) {
    requireCondition(depth <= MAX_JSON_DEPTH, 'JSON nesting exceeds the limit');
    whitespace();
    const character = source[cursor];
    if (character === '"') return string();
    if (character === '{') {
      cursor += 1; whitespace();
      const object = {}; const seen = new Set();
      if (source[cursor] === '}') { cursor += 1; return object; }
      while (cursor < source.length) {
        whitespace();
        const key = string();
        requireCondition(!seen.has(key), 'duplicate JSON field');
        seen.add(key); whitespace();
        if (source[cursor++] !== ':') fail();
        Object.defineProperty(object, key, { value: value(depth + 1), enumerable: true, writable: true, configurable: true });
        whitespace();
        const delimiter = source[cursor++];
        if (delimiter === '}') return object;
        if (delimiter !== ',') fail();
      }
      fail();
    }
    if (character === '[') {
      cursor += 1; whitespace();
      const array = [];
      if (source[cursor] === ']') { cursor += 1; return array; }
      while (cursor < source.length) {
        array.push(value(depth + 1)); whitespace();
        const delimiter = source[cursor++];
        if (delimiter === ']') return array;
        if (delimiter !== ',') fail();
      }
      fail();
    }
    for (const [literal, result] of [['true', true], ['false', false], ['null', null]]) {
      if (source.startsWith(literal, cursor)) { cursor += literal.length; return result; }
    }
    const number = source.slice(cursor).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u);
    if (!number) fail();
    cursor += number[0].length;
    const result = Number(number[0]);
    requireCondition(Number.isFinite(result), 'non-finite JSON numbers are forbidden');
    return result;
  }
  const result = value(0);
  whitespace();
  if (cursor !== source.length) fail();
  return result;
}

function regularBytes(filename, label, limit, { required = true, budget } = {}) {
  let before;
  try { before = fs.lstatSync(filename, { bigint: true }); } catch (error) {
    if (!required && error.code === 'ENOENT') return null;
    throw new CatalogError(`${label} is missing or unreadable`);
  }
  requireCondition(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n,
    `${label} must be one regular, non-linked file`);
  requireCondition(before.size <= BigInt(limit), `${label} exceeds ${limit} bytes`);
  if (budget) {
    budget.input -= Number(before.size);
    requireCondition(budget.input >= 0, 'combined SKILL.md inputs exceed 64 MiB');
  }
  let descriptor;
  try {
    descriptor = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = fs.fstatSync(descriptor, { bigint: true });
    requireCondition(opened.isFile() && opened.nlink === 1n && opened.dev === before.dev && opened.ino === before.ino
      && opened.size === before.size && opened.mtimeNs === before.mtimeNs, `${label} changed before reading`);
    const bytes = Buffer.alloc(Number(opened.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = fs.readSync(descriptor, bytes, length, bytes.length - length, length);
      if (read === 0) break;
      length += read;
    }
    requireCondition(length === Number(opened.size), `${label} changed while being read`);
    const after = fs.lstatSync(filename, { bigint: true });
    requireCondition(after.dev === before.dev && after.ino === before.ino && after.size === before.size
      && after.nlink === 1n && after.ctimeNs === before.ctimeNs && after.mtimeNs === before.mtimeNs, `${label} changed while being read`);
    return bytes.subarray(0, length);
  } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

function parseScalar(source, label) {
  let value = source.trim();
  requireCondition(value.length > 0, `${label} is empty`);
  value = value.replace(/^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s+#.*$/u, '$1');
  if (value.startsWith('"')) {
    let parsed;
    try { parsed = JSON.parse(value); } catch { throw new CatalogError(`${label} has invalid quoting`); }
    requireCondition(typeof parsed === 'string', `${label} must be a string`);
    return parsed;
  }
  if (value.startsWith("'")) {
    requireCondition(/^'(?:[^']|'')*'$/u.test(value), `${label} has invalid quoting`);
    return value.slice(1, -1).replaceAll("''", "'");
  }
  let comment = -1;
  for (let index = 1; index < value.length; index += 1) {
    if (value[index] === '#' && /\s/u.test(value[index - 1])) { comment = index; break; }
  }
  value = (comment === -1 ? value : value.slice(0, comment)).trimEnd();
  requireCondition(value.length > 0 && !/^[\[\{&*!|>#]/u.test(value),
    `${label} must use a plain or quoted scalar`);
  requireCondition(!/:(?:\s|$)/u.test(value), `${label} contains an unquoted mapping separator`);
  requireCondition(!/[\x00-\x1f\x7f]/u.test(value), `${label} contains a control character`);
  requireCondition(!/^(?:true|false|null|~|\.nan|[-+]?\.inf)$/iu.test(value)
    && !/^[-+]?(?:0x[\da-f]+|0o[0-7]+|(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)$/iu.test(value),
    `${label} must be a string, not a YAML boolean, null, or number`);
  return value;
}

export function parseSkillSummary(bytes, expectedName, layout = 'repository') {
  requireCondition(LAYOUT.has(layout), 'invalid skill layout');
  const limit = layout === 'global' ? 1024 : 220;
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new CatalogError(`${expectedName}/SKILL.md must be UTF-8`); }
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  requireCondition(lines[0] === '---', `${expectedName}/SKILL.md must start with frontmatter`);
  const end = lines.indexOf('---', 1);
  requireCondition(end > 1, `${expectedName}/SKILL.md has unterminated frontmatter`);
  let name; let description; let tags = []; let section = ''; let metadataIndent;
  const seen = new Set();
  let index = 1;
  while (index < end) {
    const line = lines[index++];
    if (layout === 'global' && line.trim() && !line.trimStart().startsWith('#')) {
      if (!/^\s/u.test(line)) {
        requireCondition(/^[a-z][a-z0-9_-]*:(?:\s|$)/u.test(line), 'unsupported global frontmatter field');
      } else {
        requireCondition(section !== 'description' && section !== 'name', 'unsupported wrapped skill metadata');
      }
    }
    const top = /^([a-z][a-z0-9_-]*):(?:\s*(.*))?$/u.exec(line);
    if (top) {
      section = top[1];
      metadataIndent = undefined;
      requireCondition(!seen.has(section), `${expectedName}/SKILL.md has duplicate frontmatter fields`);
      seen.add(section);
      if (section === 'name') name = parseScalar(top[2] ?? '', 'skill name');
      if (section === 'description') {
        const scalar = top[2] ?? '';
        if (['|', '|-', '>', '>-'].includes(scalar)) {
          const fragments = [];
          let indent;
          while (index < end && (!lines[index].trim() || lines[index].startsWith(' '))) {
            const next = lines[index++];
            if (layout === 'global' && next.trim()) {
              indent ??= next.length - next.trimStart().length;
              requireCondition(next.startsWith(' '.repeat(indent)) && !next.includes('\t'), 'invalid description block');
            }
            fragments.push(next.trim());
          }
          description = fragments.join(' ').trim();
        } else {
          // Only fold the supported single-value flow form. Never index just its first line.
          const fragments = [scalar.trimEnd()];
          const commented = /(?:^|\s)#/u.test(scalar);
          let sawComment = false;
          while (layout === 'global' && index < end && (!lines[index].trim() || /^[ \t]/u.test(lines[index]))) {
            const next = lines[index++];
            if (!next.trim()) continue;
            if (next.trimStart().startsWith('#') && !scalar.startsWith("'")) {
              sawComment = true; continue;
            }
            requireCondition(!sawComment && /^  [^ \t]/u.test(next)
              && !/[\t]|(?:^|\s)#/u.test(next) && !commented
              && !scalar.startsWith('"') && !scalar.startsWith('#') && scalar.length > 0,
              'unsupported wrapped skill description');
            fragments.push(next.trim());
          }
          description = parseScalar(fragments.join(' '), 'skill description');
          if (fragments.length > 1 && scalar.startsWith("'")) description = description.trimEnd();
        }
      }
      continue;
    }
    const metadata = /^( +)([a-z][a-z0-9_-]*):\s*(.*)$/u.exec(line);
    if (section === 'metadata' && metadata) {
      metadataIndent ??= metadata[1].length;
      requireCondition(metadata[1].length >= metadataIndent, `${expectedName}/SKILL.md has inconsistent metadata indentation`);
    }
    if (section === 'metadata' && metadata?.[2] === 'tags' && metadata[1].length === metadataIndent) {
      requireCondition(!seen.has('metadata.tags'), `${expectedName}/SKILL.md has duplicate metadata tags`);
      seen.add('metadata.tags');
      const raw = parseScalar(metadata[3], 'skill tags');
      tags = [...new Set(raw.split(',').map(tag => validSlug(tag.trim(), 'skill tag', 48)))].sort();
    }
  }
  validSlug(name, 'skill name');
  requireCondition(name === expectedName, `${expectedName}/SKILL.md name must match its directory`);
  requireCondition(typeof description === 'string' && description.trim() === description
    && description.length > 0 && [...description].length <= limit && description.isWellFormed()
    && !/[\x00-\x1f\x7f]/u.test(description),
  `${expectedName}/SKILL.md description must be nonblank and at most ${limit} characters`);
  requireCondition(tags.length <= 16, `${expectedName}/SKILL.md has more than 16 catalog tags`);
  return { name, description, tags };
}

function directoryIdentity(filename, label) {
  const requested = path.resolve(filename);
  let linkInfo; let resolved;
  try { linkInfo = fs.lstatSync(requested, { bigint: true }); resolved = fs.realpathSync.native(requested); }
  catch { throw new CatalogError(`${label} is unreadable`); }
  requireCondition(linkInfo.isDirectory() && !linkInfo.isSymbolicLink(), `${label} must be a real directory`);
  const info = fs.lstatSync(resolved, { bigint: true });
  requireCondition(info.isDirectory() && !info.isSymbolicLink(), `${label} must resolve to a real directory`);
  return { requested, resolved, dev: info.dev, ino: info.ino };
}

function assertDirectoryIdentity(identity, label) {
  let info; let resolved;
  try { info = fs.lstatSync(identity.resolved, { bigint: true }); resolved = fs.realpathSync.native(identity.requested); }
  catch { throw new CatalogError(`${label} changed during catalog operation`); }
  requireCondition(info.isDirectory() && !info.isSymbolicLink() && info.dev === identity.dev && info.ino === identity.ino
    && resolved === identity.resolved, `${label} changed during catalog operation`);
}

function collectionConfig(input, { layout = 'repository', allowPackageLinkRoots = [], expectedLinkSet, allowEntrypoints = [] } = {}) {
  requireCondition(typeof input === 'string' && input.length > 0, 'collection root is required');
  requireCondition(LAYOUT.has(layout), 'layout must be repository or global');
  requireCondition(Array.isArray(allowPackageLinkRoots), 'allowed package link roots must be an array');
  requireCondition(layout === 'global' || allowPackageLinkRoots.length === 0,
    'package link roots are supported only by the global layout');
  const rootIdentity = directoryIdentity(input, 'collection root');
  const skillsRelative = layout === 'repository' ? path.join('.agents', 'skills') : 'skills';
  if (layout === 'repository') directoryIdentity(path.join(rootIdentity.resolved, '.agents'), '.agents');
  const skillsIdentity = directoryIdentity(path.join(rootIdentity.resolved, skillsRelative), skillsRelative);
  const linkRoots = allowPackageLinkRoots.map((entry, index) => directoryIdentity(entry, `package link root ${index + 1}`));
  requireCondition(new Set(linkRoots.map(entry => entry.resolved)).size === linkRoots.length,
    'package link roots must be distinct');
  if (expectedLinkSet !== undefined) {
    requireCondition(typeof expectedLinkSet === 'string' && /^[a-f0-9]{64}$/u.test(expectedLinkSet)
      && linkRoots.length === 1 && allowPackageLinkRoots[0] === linkRoots[0].resolved
      && !linkRoots[0].resolved.split(path.sep).includes('.system'),
      'pinned links require one physical package root and a lowercase SHA-256 digest');
  }
  requireCondition(Array.isArray(allowEntrypoints) && (allowEntrypoints.length === 0
    || (layout === 'global' && typeof process.getuid === 'function' && allowEntrypoints.length <= MAX_DIRECTORY_ENTRIES)),
    'explicit entrypoints require a local POSIX global layout');
  if (expectedLinkSet !== undefined || allowEntrypoints.length) {
    requireCondition(['linux', 'darwin'].includes(process.platform) && input === rootIdentity.resolved,
      'exact grants require a physical absolute collection root on Linux or macOS');
    requireCondition(process.getuid() === process.geteuid(), 'entrypoint ownership mismatch');
  }
  const entrypoints = new Map();
  for (const target of allowEntrypoints) {
    requireCondition(typeof target === 'string' && path.isAbsolute(target) && path.resolve(target) === target
      && path.basename(target) === 'SKILL.md', 'expected an exact physical SKILL.md path');
    const name = validSlug(path.basename(path.dirname(target)), 'entrypoint package name');
    requireCondition(!entrypoints.has(name), 'duplicate entrypoint permission');
    const link = path.join(skillsIdentity.resolved, name, 'SKILL.md');
    requireCondition(!target.startsWith(skillsIdentity.resolved + path.sep) && !target.split(path.sep).includes('.system'),
      'entrypoint source must be distinct and outside reserved paths');
    entrypoints.set(name, { link, target, identity: entrypointIdentity(link, target) });
  }
  const output = path.join(rootIdentity.resolved, 'skills-catalog.json');
  requireCondition(path.dirname(output) === rootIdentity.resolved && path.basename(output) === 'skills-catalog.json',
    'catalog output must be exactly <collection-root>/skills-catalog.json');
  return { layout, root: rootIdentity.resolved, rootIdentity, skillsIdentity, linkRoots, output, expectedLinkSet, entrypoints };
}

function assertCollectionStable(config, verifySources = true) {
  assertDirectoryIdentity(config.rootIdentity, 'collection root');
  assertDirectoryIdentity(config.skillsIdentity, `${config.layout} skill directory`);
  for (const [index, identity] of config.linkRoots.entries()) assertDirectoryIdentity(identity, `package link root ${index + 1}`);
  for (const { link, target, identity } of config.entrypoints.values()) {
    requireCondition(entrypointIdentity(link, target) === identity, 'approved entrypoint changed');
  }
  if (verifySources && (config.expectedLinkSet !== undefined || config.entrypoints.size)) {
    const files = new Set([config.root, config.skillsIdentity.resolved]);
    for (const { link, target } of config.entrypoints.values()) {
      for (const file of [link, target]) { files.add(path.dirname(file)); files.add(file); }
    }
    if (config.expectedLinkSet !== undefined) {
      const root = config.linkRoots[0].resolved;
      files.add(root);
      const names = verifyLinks(config, boundedEntries(config.skillsIdentity.resolved));
      for (const name of names) {
        files.add(path.join(config.skillsIdentity.resolved, name));
        files.add(path.join(root, name));
        const source = path.join(root, name, 'SKILL.md');
        const info = fs.lstatSync(source);
        requireCondition(info.isFile() && info.nlink === 1, 'expected one regular linked package entrypoint');
        files.add(source);
      }
    }
    if (fs.existsSync(config.output)) files.add(config.output);
    assertOwnerAccess([...files], config);
  }
  requireCondition(path.dirname(config.output) === config.root && path.basename(config.output) === 'skills-catalog.json',
    'catalog output escaped the collection root');
}

function validateCatalogPath(value, name) {
  requireCondition(typeof value === 'string' && value.length <= 1024 && !value.includes('\\'),
    'catalog path must be a bounded POSIX path');
  const parts = value.split('/');
  const repository = parts.length === 3 && parts[0] === '.agents' && parts[1] === 'skills';
  const global = parts.length >= 2 && parts[0] === 'skills';
  const skillParts = repository ? parts.slice(2) : global ? parts.slice(1) : [];
  requireCondition(skillParts.length > 0 && skillParts.length <= 24
    && skillParts.every(part => NAME.test(part)) && skillParts.at(-1) === name,
  'catalog path must be a safe repository or global skill path matching the skill name');
  return value;
}

export function validateCatalogData(value) {
  exactFields(value, ['schema_version', 'skills'], 'catalog');
  requireCondition(value.schema_version === 1, 'catalog schema_version must be 1');
  requireCondition(Array.isArray(value.skills) && value.skills.length > 0 && value.skills.length <= MAX_CATALOG_ENTRIES,
    `catalog must contain between 1 and ${MAX_CATALOG_ENTRIES} skills`);
  const fields = ['name', 'path', 'description', 'tags'];
  const names = new Set(); const paths = new Set();
  for (const entry of value.skills) {
    exactFields(entry, fields, 'catalog entry');
    validSlug(entry.name, 'catalog skill name');
    requireCondition(!names.has(entry.name), 'catalog skill names must be distinct');
    names.add(entry.name);
    validateCatalogPath(entry.path, entry.name);
    const limit = entry.path.startsWith('skills/') ? 1024 : 220;
    requireCondition(!paths.has(entry.path), 'catalog paths must be distinct');
    paths.add(entry.path);
    requireCondition(typeof entry.description === 'string' && entry.description.trim() === entry.description
      && entry.description.length > 0 && [...entry.description].length <= limit
      && entry.description.isWellFormed() && !/[\x00-\x1f\x7f]/u.test(entry.description),
    `catalog description must be nonblank and at most ${limit} characters`);
    requireCondition(Array.isArray(entry.tags) && entry.tags.length <= 16, 'catalog tags must be a bounded array');
    const tags = entry.tags.map(tag => validSlug(tag, 'catalog tag', 48));
    requireCondition(new Set(tags).size === tags.length && [...tags].sort().every((tag, index) => tag === tags[index]),
      'catalog tags must be distinct and sorted');
  }
  requireCondition([...names].sort().every((name, index) => name === value.skills[index].name),
    'catalog skills must be sorted by name');
  return value;
}

function readCatalog(config, { required = true } = {}) {
  assertCollectionStable(config);
  try {
    fs.lstatSync(path.join(config.root, 'catalog.json'));
    throw new CatalogError('legacy catalog.json must be removed; skills-catalog.json is the only canonical manifest');
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    if (error.code !== 'ENOENT') throw new CatalogError('legacy catalog.json is unreadable and must be removed');
  }
  const bytes = regularBytes(config.output, 'skills-catalog.json', MAX_CATALOG_BYTES, { required });
  if (bytes === null) return { filename: config.output, bytes: null, value: null, mode: null };
  const mode = fs.lstatSync(config.output).mode & 0o777;
  let value;
  try { value = strictJson(bytes); } catch { throw new CatalogError('skills-catalog.json must be valid UTF-8 JSON'); }
  validateCatalogData(value);
  return { filename: config.output, bytes, value, mode };
}

function catalogEntry(scanPath, relativeParts, prefix, budget, entrypoint) {
  requireCondition(relativeParts.length > 0 && relativeParts.length <= 24
    && relativeParts.every(part => NAME.test(part)), 'skill package path must contain only lowercase ASCII slugs');
  const expectedName = relativeParts.at(-1);
  const bytes = regularBytes(entrypoint?.target ?? path.join(scanPath, 'SKILL.md'), `${relativeParts.join('/')}/SKILL.md`, MAX_SKILL_BYTES, { budget });
  const summary = parseSkillSummary(bytes, expectedName, prefix === 'skills' ? 'global' : 'repository');
  const entry = { name: expectedName, path: `${prefix}/${relativeParts.join('/')}`, description: summary.description, tags: summary.tags };
  budget.packagePaths.set(entry.path, scanPath);
  // Stop accumulating metadata when even the compact entries cannot fit.
  budget.output -= Buffer.byteLength(JSON.stringify(entry));
  requireCondition(budget.output >= 0, 'derived skills-catalog.json exceeds 1 MiB');
  return entry;
}

function discoverRepository(config, budget) {
  const entries = boundedEntries(config.skillsIdentity.resolved, MAX_DIRECTORY_ENTRIES, 'repository discovery');
  const packages = [];
  for (const entry of entries) {
    requireCondition(!entry.isSymbolicLink(), `${entry.name} must not be a symbolic link`);
    if (entry.isFile()) {
      requireCondition(entry.name === 'AGENTS.md', 'the canonical skill directory may contain only package directories and AGENTS.md');
      continue;
    }
    requireCondition(entry.isDirectory(), `${entry.name} must be a package directory`);
    packages.push(catalogEntry(path.join(config.skillsIdentity.resolved, entry.name), [entry.name], '.agents/skills', budget));
  }
  return packages;
}

function directAllowedTarget(config, linkPath, linkName) {
  requireCondition(config.linkRoots.length > 0, `${linkName} is a symbolic link; pass an explicit --allow-package-link-root`);
  let resolved;
  try { resolved = fs.realpathSync.native(linkPath); }
  catch { throw new CatalogError(`${linkName} has an unreadable symbolic-link target`); }
  const allowed = config.linkRoots.find(identity => {
    const relative = path.relative(identity.resolved, resolved);
    return relative.length > 0 && !relative.startsWith(`..${path.sep}`) && relative !== '..'
      && !path.isAbsolute(relative) && !relative.includes(path.sep);
  });
  requireCondition(allowed !== undefined, `${linkName} resolves outside the allowed package link roots`);
  requireCondition(path.basename(resolved) === linkName, `${linkName} link target must have the same package name`);
  const info = fs.lstatSync(resolved, { bigint: true });
  requireCondition(info.isDirectory() && !info.isSymbolicLink(), `${linkName} link target must be a real directory`);
  return { resolved, info, allowed };
}

function boundedEntries(directory, maximum = MAX_DIRECTORY_ENTRIES, label = 'global discovery') {
  const entries = [];
  const handle = fs.opendirSync(directory);
  try {
    let entry;
    while ((entry = handle.readSync()) !== null) {
      entries.push(entry);
      requireCondition(entries.length <= maximum,
        `${label} exceeds ${maximum} entries in one directory`);
    }
  } finally {
    handle.closeSync();
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name));
}

// A mode check alone misses extended ACLs on macOS. Inspect metadata only,
// with a fixed system binary and no shell, inherited flags or locale settings.
function ownerSnapshot(files, config) {
  const uid = BigInt(process.getuid());
  const identities = [];
  const transaction = [];
  for (const file of files) {
    const info = fs.lstatSync(file, { bigint: true });
    requireCondition(info.uid === uid && (info.isSymbolicLink() || !(info.mode & 0o022n)),
      'linked source requires owner-only writers');
    transaction.push(info.dev, info.ino, info.ctimeNs, info.size);
    // Staging changes the output directory, and replacement changes the output itself.
    if (file !== config.output && file !== config.root) {
      identities.push(info.dev, info.ino, info.ctimeNs, info.size);
    }
  }
  const snapshot = identities.join('/');
  config.sourceIdentity ??= snapshot;
  requireCondition(config.sourceIdentity === snapshot, 'linked source changed during catalog operation');
  return transaction.join('/');
}

function assertOwnerAccess(files, config) {
  const before = ownerSnapshot(files, config);
  const flags = process.platform === 'darwin' ? '-ldne' : '-ldn';
  const result = childProcess.spawnSync('/bin/ls', [flags, ...files], {
    env: { LC_ALL: 'C' }, encoding: 'utf8', timeout: 2000, maxBuffer: 1024 * 1024,
  });
  const rows = result.stdout?.trimEnd().split('\n');
  requireCondition(result.status === 0 && !result.stderr && rows?.length === files.length
    && rows.every(row => /^[-dl][rwxStTs-]{9}[@.]?\s/u.test(row)),
    'linked source ACL unavailable or extended permissions present');
  requireCondition(before === ownerSnapshot(files, config), 'catalog paths changed during ACL check');
}

function entrypointIdentity(link, target) {
  const uid = BigInt(process.getuid());
  const ids = [];
  for (const file of [link, target]) {
    const parent = path.dirname(file);
    requireCondition(fs.realpathSync.native(parent) === parent, 'entrypoint parent must be physical');
    const dir = fs.lstatSync(parent, { bigint: true });
    const info = fs.lstatSync(file, { bigint: true });
    requireCondition(dir.isDirectory() && dir.uid === uid && !(dir.mode & 0o022n)
      && info.uid === uid && info.nlink === 1n, 'entrypoint ownership mismatch');
    if (file === link) {
      requireCondition(info.isSymbolicLink() && fs.readlinkSync(link) === target, 'expected exact entrypoint link');
    } else {
      requireCondition(info.isFile() && !(info.mode & 0o022n), 'entrypoint target must be a private-writer regular file');
    }
    ids.push(dir.dev, dir.ino, info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size);
  }
  return ids.join('/');
}

function verifyLinks(config, entries) {
  if (config.expectedLinkSet === undefined) return [];
  const names = entries.filter(entry => entry.name !== '.system' && entry.name !== '.DS_Store'
    && entry.isSymbolicLink()).map(entry => entry.name).sort();
  const digest = createHash('sha256').update(names.map(name => name + '\n').join('')).digest('hex');
  requireCondition(digest === config.expectedLinkSet, 'approved package link set changed');
  for (const name of names) {
    validSlug(name, 'linked skill directory name');
    const link = path.join(config.skillsIdentity.resolved, name);
    const direct = path.join(config.linkRoots[0].resolved, name);
    requireCondition(fs.readlinkSync(link) === direct && fs.realpathSync.native(link) === direct,
      'expected a direct absolute package link');
  }
  return names;
}

function discoverGlobal(config, budget) {
  const packages = []; let directories = 0;
  const walk = (directory, relativeParts) => {
    directories += 1;
    requireCondition(directories <= MAX_DIRECTORIES, `global discovery exceeds ${MAX_DIRECTORIES} directories`);
    const before = fs.lstatSync(directory, { bigint: true });
    requireCondition(before.isDirectory() && !before.isSymbolicLink(), `${relativeParts.join('/')} must be a real directory`);
    const entries = boundedEntries(directory);
    const skill = entries.find(entry => entry.name === 'SKILL.md');
    if (skill !== undefined) {
      const approved = relativeParts.length === 1 ? config.entrypoints.get(relativeParts[0]) : undefined;
      if (approved) {
        requireCondition(skill.isSymbolicLink() && entrypointIdentity(approved.link, approved.target) === approved.identity,
          'approved entrypoint changed before reading');
      } else {
        requireCondition(skill.isFile() && !skill.isSymbolicLink(), `${relativeParts.join('/')}/SKILL.md must be a regular file`);
      }
      packages.push(catalogEntry(directory, relativeParts, 'skills', budget, approved));
      const after = fs.lstatSync(directory, { bigint: true });
      requireCondition(after.dev === before.dev && after.ino === before.ino,
        `${relativeParts.join('/')} changed during discovery`);
      return;
    }
    for (const entry of entries) {
      const child = path.join(directory, entry.name);
      const info = fs.lstatSync(child);
      requireCondition(!info.isSymbolicLink(), `${relativeParts.concat(entry.name).join('/')} must not be a symbolic link`);
      if (info.isDirectory()) walk(child, relativeParts.concat(entry.name));
    }
    const after = fs.lstatSync(directory, { bigint: true });
    requireCondition(after.dev === before.dev && after.ino === before.ino,
      `${relativeParts.join('/')} changed during discovery`);
  };
  const entries = boundedEntries(config.skillsIdentity.resolved);
  verifyLinks(config, entries);
  for (const entry of entries) {
    if (entry.name === '.system' || entry.name === '.DS_Store') continue;
    const child = path.join(config.skillsIdentity.resolved, entry.name);
    const info = fs.lstatSync(child);
    if (info.isSymbolicLink()) {
      validSlug(entry.name, 'linked skill directory name');
      const target = directAllowedTarget(config, child, entry.name);
      const value = catalogEntry(target.resolved, [entry.name], 'skills', budget);
      const after = fs.lstatSync(target.resolved, { bigint: true });
      requireCondition(fs.realpathSync.native(child) === target.resolved
        && after.dev === target.info.dev && after.ino === target.info.ino,
        `${entry.name} link target changed during discovery`);
      assertDirectoryIdentity(target.allowed, `allowed package root for ${entry.name}`);
      packages.push(value);
      continue;
    }
    requireCondition(info.isDirectory(), `${entry.name} must be a package directory or documented host entry`);
    walk(child, [entry.name]);
  }
  const names = new Set();
  for (const entry of packages) {
    requireCondition(!names.has(entry.name), `global package name ${entry.name} is ambiguous`);
    names.add(entry.name);
  }
  return packages.sort((left, right) => left.name.localeCompare(right.name));
}

function desiredCatalog(config) {
  assertCollectionStable(config, config.sourceIdentity === undefined);
  const budget = { input: MAX_INPUT_BYTES, output: MAX_CATALOG_BYTES, packagePaths: new Map() };
  const skills = config.layout === 'repository'
    ? discoverRepository(config, budget)
    : discoverGlobal(config, budget);
  requireCondition(skills.length > 0, 'skill directory must contain at least one package');
  assertCollectionStable(config);

  const value = validateCatalogData({ schema_version: 1, skills });
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  requireCondition(bytes.length <= MAX_CATALOG_BYTES, 'derived skills-catalog.json exceeds 1 MiB');
  return { value, bytes, packagePaths: budget.packagePaths };
}

function difference(current, desired) {
  const before = new Map((current?.skills ?? []).map(entry => [entry.name, entry]));
  const after = new Map(desired.skills.map(entry => [entry.name, entry]));
  return {
    added: [...after.keys()].filter(name => !before.has(name)),
    removed: [...before.keys()].filter(name => !after.has(name)),
    refreshed: [...after.keys()].filter(name => before.has(name)
      && JSON.stringify(before.get(name)) !== JSON.stringify(after.get(name))),
  };
}

/** Derive canonical metadata from package entrypoints without reading or writing a catalog. */
export function deriveCatalog(input, options = {}) {
  return desiredCatalog(collectionConfig(input, options)).value;
}

export function inspectCatalog(input, options = {}) {
  const config = collectionConfig(input, options);
  const current = readCatalog(config);
  return { schema_version: 1, layout: config.layout, catalog: config.output,
    packages: current.value.skills.length };
}

/** One strictly decoded snapshot, compared with the current entrypoints. */
export function readCheckedCatalog(input, options = {}) {
  const config = collectionConfig(input, options);
  const current = readCatalog(config);
  const desired = desiredCatalog(config);
  requireCondition(current.bytes.equals(desired.bytes),
    'skills-catalog.json is stale; run sync and inspect the diff');
  return { value: current.value, bytes: current.bytes, packagePaths: desired.packagePaths, layout: config.layout, catalog: config.output };
}

export function checkCatalog(input, options = {}) {
  const checked = readCheckedCatalog(input, options);
  return { schema_version: 1, layout: checked.layout, catalog: checked.catalog,
    packages: checked.value.skills.length, changed: false, added: [], removed: [], refreshed: [] };
}

/** Inspect the preimage and derive the exact replacement once, without staging files. */
export function previewCatalog(input, options = {}) {
  const config = collectionConfig(input, options);
  const current = readCatalog(config, { required: false });
  const { value: desired, bytes: next } = desiredCatalog(config);
  return { config, current, desired, next };
}

export function syncCatalog(input, options = {}) {
  const { config, current, desired, next } = previewCatalog(input, options);
  const changes = difference(current.value, desired);
  if (options.dryRun === true) return { schema_version: 1, layout: config.layout, catalog: config.output,
    packages: desired.skills.length, changed: !current.bytes?.equals(next), dry_run: true, written: false, ...changes };
  if (current.bytes?.equals(next)) return { schema_version: 1, layout: config.layout, catalog: config.output,
    packages: desired.skills.length, changed: false, ...changes };
  const temporary = path.join(config.root, `.skills-catalog.json.tmp-${process.pid}-${Date.now()}`);
  requireCondition(path.dirname(temporary) === config.root, 'temporary catalog escaped the collection root');
  let descriptor; let staged; let replaced = false;
  try {
    assertCollectionStable(config, false);
    descriptor = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
      | fs.constants.O_NOFOLLOW, 0o600);
    staged = fs.fstatSync(descriptor, { bigint: true });
    fs.writeFileSync(descriptor, next);
    fs.fchmodSync(descriptor, current.mode ?? 0o644);
    fs.fsyncSync(descriptor);
    staged = fs.fstatSync(descriptor, { bigint: true });
    fs.closeSync(descriptor); descriptor = undefined;
    assertCollectionStable(config);
    const observedStage = fs.lstatSync(temporary, { bigint: true });
    requireCondition(staged.dev === observedStage.dev && staged.ino === observedStage.ino
      && staged.ctimeNs === observedStage.ctimeNs, 'temporary catalog identity changed before replacement');
    requireCondition(regularBytes(temporary, 'temporary skills catalog', MAX_CATALOG_BYTES).equals(next),
      'temporary skills catalog changed before replacement');
    const observed = regularBytes(current.filename, 'skills-catalog.json', MAX_CATALOG_BYTES, { required: false });
    requireCondition((observed === null && current.bytes === null)
      || (observed !== null && current.bytes !== null && observed.equals(current.bytes)),
    'skills-catalog.json changed before replacement');
    requireCondition((observed === null && current.mode === null)
      || (observed !== null && (fs.lstatSync(current.filename).mode & 0o777) === current.mode),
    'skills-catalog.json permissions changed before replacement');
    assertCollectionStable(config, false);
    fs.renameSync(temporary, current.filename);
    replaced = true;
    requireCondition(regularBytes(current.filename, 'skills-catalog.json', MAX_CATALOG_BYTES).equals(next),
      'skills-catalog.json changed during replacement');
    assertCollectionStable(config);
    const directory = fs.openSync(config.root, fs.constants.O_RDONLY);
    try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  } catch (error) {
    if (replaced)
      throw new CatalogError('catalog was replaced but verification failed; stop and inspect before recovery');
    throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (staged && !replaced) {
      const remaining = fs.lstatSync(temporary, { bigint: true, throwIfNoEntry: false });
      if (remaining?.dev === staged.dev && remaining.ino === staged.ino) fs.unlinkSync(temporary);
    }
  }
  return { schema_version: 1, layout: config.layout, catalog: config.output,
    packages: desired.skills.length, changed: true, ...changes };
}

function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') return {
    usage: 'catalog_tools.mjs <inspect|check|sync> <collection-root> [--layout <repository|global>] [--allow-package-link-root <path>] [--expect-link-set-sha256 <digest>] [--allow-entrypoint <absolute-file>] [--dry-run]',
    effects: 'Only sync writes skills-catalog.json; --dry-run previews without writing.',
    exits: { 0: 'success', 1: 'invalid input or stale catalog' }
  };
  requireCondition(argv.length >= 2 && ['inspect', 'check', 'sync'].includes(argv[0]),
    'usage: catalog_tools.mjs <inspect|check|sync> <collection-root> [--layout <repository|global>] [--allow-package-link-root <path>] [--expect-link-set-sha256 <digest>] [--allow-entrypoint <absolute-file>] [--dry-run]');
  const command = argv[0]; const root = argv[1];
  let layout; let dryRun = false; let expectedLinkSet;
  const allowPackageLinkRoots = []; const allowEntrypoints = [];
  for (let index = 2; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--dry-run') {
      requireCondition(command === 'sync' && !dryRun, '--dry-run applies once to sync only');
      dryRun = true; continue;
    }
    const value = argv[++index];
    requireCondition(value !== undefined && !value.startsWith('--'), `${flag} requires a value`);
    if (flag === '--layout') { requireCondition(layout === undefined, 'duplicate layout'); layout = value; continue; }
    if (flag === '--expect-link-set-sha256') {
      requireCondition(expectedLinkSet === undefined, 'duplicate link set');
      expectedLinkSet = value; continue;
    }
    if (flag === '--allow-entrypoint') { allowEntrypoints.push(value); continue; }
    if (flag === '--allow-package-link-root') { allowPackageLinkRoots.push(value); continue; }
    throw new CatalogError(`unknown option: ${flag}`);
  }
  const options = { layout, allowPackageLinkRoots, dryRun, expectedLinkSet, allowEntrypoints };
  if (command === 'inspect') return inspectCatalog(root, options);
  return command === 'check' ? checkCatalog(root, options) : syncCatalog(root, options);
}

const isMainModule = process.argv[1] && fs.realpathSync.native(fileURLToPath(import.meta.url))
  === fs.realpathSync.native(process.argv[1]);
if (isMainModule) {
  try { process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)))}\n`); }
  catch (error) { process.stderr.write(`${error.name}: ${error.message}\n`); process.exitCode = 1; }
}
