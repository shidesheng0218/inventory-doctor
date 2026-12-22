import { readFileSync } from 'node:fs';
import { SOURCE_INPUT_FIELDS, SOURCE_KINDS, type SourceKind } from './types.js';

// Single source of truth for source metadata shared by the CLI, MCP and the
// GitHub Action. Runtime loaders live in src/sources/*; this manifest carries
// only the declarative facts those surfaces need.
export interface SourceManifestEntry {
  kind: SourceKind;
  prefix: string | null;
  flag: string | null;
  optionKey: string | null;
  argument: string;
  inputField: 'path' | 'name' | 'ref';
  summary: string;
  mcpDescription: string;
  multiple: boolean;
  emptyError: string | null;
}

export interface SourceFlagDefinition extends SourceManifestEntry {
  flag: string;
  optionKey: string;
}

export interface SourceManifest {
  version: 1;
  sources: SourceManifestEntry[];
}

function readSourceRegistryFile(): unknown {
  // Resolves to the package root both from src/sources/ and dist/sources/.
  return JSON.parse(readFileSync(new URL('../../source-registry.json', import.meta.url), 'utf8'));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function loadSourceManifest(raw: unknown = readSourceRegistryFile()): SourceManifest {
  if (!isObject(raw) || raw['version'] !== 1 || !Array.isArray(raw['sources'])) {
    throw new Error('Invalid source registry: expected version 1 and a sources array.');
  }

  const kinds = new Set<SourceKind>();
  const prefixes = new Set<string>();
  const flags = new Set<string>();
  const optionKeys = new Set<string>();
  const sources: SourceManifestEntry[] = [];

  for (const entry of raw['sources']) {
    if (!isObject(entry)) throw new Error('Invalid source registry entry: expected an object.');
    const kind = entry['kind'];
    if (typeof kind !== 'string' || !(SOURCE_KINDS as readonly string[]).includes(kind)) {
      throw new Error(`Invalid source registry kind ${JSON.stringify(kind)}.`);
    }
    if (kinds.has(kind as SourceKind)) throw new Error(`Duplicate source registry kind ${JSON.stringify(kind)}.`);
    kinds.add(kind as SourceKind);

    const prefix = entry['prefix'];
    if (prefix !== null && (typeof prefix !== 'string' || !/^[a-z][a-z-]*:$/.test(prefix))) {
      throw new Error(`Invalid source registry prefix ${JSON.stringify(prefix)}.`);
    }
    if (prefix !== null) {
      if (prefixes.has(prefix)) throw new Error(`Duplicate source registry prefix ${JSON.stringify(prefix)}.`);
      for (const existing of prefixes) {
        if (prefix.startsWith(existing) || existing.startsWith(prefix)) {
          throw new Error(`Overlapping source registry prefixes ${JSON.stringify(existing)} and ${JSON.stringify(prefix)}.`);
        }
      }
      prefixes.add(prefix);
    }

    const flag = entry['flag'];
    const optionKey = entry['optionKey'];
    if ((flag === null) !== (optionKey === null)) {
      throw new Error(`Invalid source registry entry ${JSON.stringify(kind)}: flag and optionKey must both be null or both be set.`);
    }
    if (flag !== null) {
      if (typeof flag !== 'string' || !/^--[a-z][a-z-]*$/.test(flag)) {
        throw new Error(`Invalid source registry flag ${JSON.stringify(flag)}.`);
      }
      if (flags.has(flag)) throw new Error(`Duplicate source registry flag ${JSON.stringify(flag)}.`);
      flags.add(flag);
    }
    if (optionKey !== null) {
      if (typeof optionKey !== 'string' || optionKey === '') {
        throw new Error(`Invalid source registry optionKey ${JSON.stringify(optionKey)}.`);
      }
      if (optionKeys.has(optionKey)) throw new Error(`Duplicate source registry optionKey ${JSON.stringify(optionKey)}.`);
      optionKeys.add(optionKey);
    }

    const argument = entry['argument'];
    const inputField = entry['inputField'];
    const summary = entry['summary'];
    const mcpDescription = entry['mcpDescription'];
    const multiple = entry['multiple'];
    const emptyError = entry['emptyError'];
    if (typeof argument !== 'string' || argument === '') throw new Error(`Invalid source registry argument for ${kind}.`);
    if (inputField !== 'path' && inputField !== 'name' && inputField !== 'ref') {
      throw new Error(`Invalid source registry inputField for ${kind}.`);
    }
    if (SOURCE_INPUT_FIELDS[kind as SourceKind] !== inputField) {
      throw new Error(`Invalid source registry inputField for ${kind}: expected ${SOURCE_INPUT_FIELDS[kind as SourceKind]}.`);
    }
    if (typeof summary !== 'string' || summary === '') throw new Error(`Invalid source registry summary for ${kind}.`);
    if (typeof mcpDescription !== 'string' || mcpDescription === '') throw new Error(`Invalid source registry mcpDescription for ${kind}.`);
    if (typeof multiple !== 'boolean') throw new Error(`Invalid source registry multiple flag for ${kind}.`);
    if (emptyError !== null && typeof emptyError !== 'string') throw new Error(`Invalid source registry emptyError for ${kind}.`);
    if (prefix === null && emptyError !== null) throw new Error(`Invalid source registry emptyError for ${kind}: expected null without a prefix.`);
    if (prefix !== null && (typeof emptyError !== 'string' || emptyError === '')) {
      throw new Error(`Invalid source registry emptyError for ${kind}: a prefixed source needs an empty-prefix error.`);
    }

    sources.push({
      kind: kind as SourceKind,
      prefix: prefix as string | null,
      flag: flag as string | null,
      optionKey: optionKey as string | null,
      argument,
      inputField,
      summary,
      mcpDescription,
      multiple,
      emptyError,
    });
  }

  for (const kind of SOURCE_KINDS) {
    if (!kinds.has(kind)) throw new Error(`Missing source registry kind ${kind}.`);
  }

  return { version: 1, sources };
}

export const SOURCE_MANIFEST: SourceManifest = loadSourceManifest();

function joinWithOr(parts: string[]): string {
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0]!;
  return `${parts.slice(0, -1).join(', ')}, or ${parts[parts.length - 1]!}`;
}

export function describeSources(): string {
  return joinWithOr(SOURCE_MANIFEST.sources.map((source) => source.mcpDescription));
}

export function describeSourceArguments(): string {
  return joinWithOr(SOURCE_MANIFEST.sources.map((source) => {
    if (source.prefix === null) return source.mcpDescription;
    if (source.kind === 'snapshot') return 'snapshot:<name>[@<id>]';
    return `${source.prefix}<${source.argument}>`;
  }));
}

export function sourceFlags(): SourceFlagDefinition[] {
  return SOURCE_MANIFEST.sources.filter(
    (source): source is SourceFlagDefinition => source.flag !== null && source.optionKey !== null,
  );
}
