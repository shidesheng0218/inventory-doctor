import type { InventoryRecord } from '../core/types.js';
import type { ColumnMapping } from '../adapters/csv/generic.js';

export const SOURCE_KINDS = ['csv', 'store', 'woo', 'bigcommerce', 'ebay', 'snapshot'] as const;

export type SourceKind = (typeof SOURCE_KINDS)[number];

// Which SourceInput field carries the value after the prefix. The mapped type
// makes a new kind a compile error until its input field is declared.
export const SOURCE_INPUT_FIELDS = {
  csv: 'path',
  store: 'name',
  woo: 'name',
  bigcommerce: 'name',
  ebay: 'name',
  snapshot: 'ref',
} as const satisfies Record<SourceKind, 'path' | 'name' | 'ref'>;

// A source argument on the command line or in MCP is a CSV path, a configured
// store reference, or a saved snapshot reference. Keep the discriminated union
// stable: library callers and tests construct these values directly.
export type SourceInput =
  | { kind: 'csv'; path: string; name?: string }
  | { kind: 'store'; name: string }
  | { kind: 'woo'; name: string }
  | { kind: 'bigcommerce'; name: string }
  | { kind: 'ebay'; name: string }
  | { kind: 'snapshot'; ref: string };

export interface LoadedSource {
  name: string;
  records: InventoryRecord[];
  detail: string;
  warnings?: string[];
}

export interface LoadOptions {
  configPath?: string | undefined;
  columnMapping?: ColumnMapping | undefined;
}

export type SourceLoader<K extends SourceKind = SourceKind> = (
  input: Extract<SourceInput, { kind: K }>,
  options: LoadOptions,
) => Promise<LoadedSource>;
