import { loadSnapshot } from '../snapshots.js';
import type { LoadOptions, LoadedSource, SourceInput } from './types.js';

export async function loadSnapshotSource(
  input: Extract<SourceInput, { kind: 'snapshot' }>,
  _options: LoadOptions,
): Promise<LoadedSource> {
  const snapshot = await loadSnapshot(input.ref);
  return {
    name: `${snapshot.name}@${snapshot.id}`,
    records: snapshot.records,
    detail: `snapshot saved ${snapshot.savedAt} (${snapshot.recordCount} records)`,
    warnings: snapshot.warnings,
  };
}
