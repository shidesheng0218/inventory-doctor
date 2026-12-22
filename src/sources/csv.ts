import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { loadCsv, type CsvAdapterResult } from '../adapters/csv/index.js';
import type { LoadOptions, LoadedSource, SourceInput } from './types.js';

export async function loadCsvSource(
  input: Extract<SourceInput, { kind: 'csv' }>,
  options: LoadOptions,
): Promise<LoadedSource> {
  let content: string;
  try {
    content = await readFile(input.path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`CSV file not found: ${input.path}`);
    }
    throw err;
  }
  const name = input.name ?? basename(input.path).replace(/\.(csv|tsv|txt)$/i, '');
  const result: CsvAdapterResult = loadCsv(content, name, options.columnMapping ?? {});
  return { name, records: result.records, detail: result.detection.reason };
}
