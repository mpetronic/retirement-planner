import { decideSync, fingerprint, withSentFingerprint, SyncMeta } from './syncState';

const META_KEY = 'retirement_planner_sync_meta';

export interface RemoteRecord<T> {
  content: T;
  revision: number;
  updatedBy?: string;
  updatedAt?: string;
  hasData: boolean;
  /** Held only inside an older cloud document, so it still has to be saved as its own record. */
  legacy?: boolean;
}

export interface SyncRecord<T> {
  id: string;
  readLocal: (remote: RemoteRecord<T> | null) => { content: T; hasData: boolean };
  writeLocal: (content: T, remote: RemoteRecord<T>) => void;
  /** Returns the new revision. Throws RevisionConflictError when the cloud has moved on. */
  push: (content: T, baseRevision: number) => Promise<number>;
  /** The part of the content that decides whether two copies differ. All of it, if not given. */
  compare?: (content: T) => unknown;
}

export interface SyncConflict<T = unknown> {
  id: string;
  local: T;
  remote: RemoteRecord<T>;
}

export interface SyncResult<T> {
  action: 'none' | 'uploaded' | 'downloaded' | 'conflict';
  conflict?: SyncConflict<T>;
  updatedBy?: string;
}

export class RevisionConflictError<T = unknown> extends Error {
  constructor(public readonly remote: RemoteRecord<T> | null) {
    super('The cloud copy changed since it was last loaded');
    this.name = 'RevisionConflictError';
  }
}

function readAllMeta(): Record<string, SyncMeta> {
  try {
    return JSON.parse(window.localStorage.getItem(META_KEY) || '{}');
  } catch {
    return {};
  }
}

export function readMeta(id: string): SyncMeta {
  return readAllMeta()[id] ?? { revision: null, fingerprint: null };
}

export function writeMeta(id: string, meta: SyncMeta): void {
  window.localStorage.setItem(META_KEY, JSON.stringify({ ...readAllMeta(), [id]: meta }));
}

export async function syncRecord<T>(
  record: SyncRecord<T>,
  remote: RemoteRecord<T> | null,
  isRetry = false
): Promise<SyncResult<T>> {
  const fingerprintOf = (content: T) => fingerprint(record.compare ? record.compare(content) : content);
  let meta = readMeta(record.id);
  const local = record.readLocal(remote);
  const localFingerprint = fingerprintOf(local.content);
  // A fingerprint of the whole content was stored before the record compared only part of it
  if (record.compare && meta.fingerprint === fingerprint(local.content)) {
    meta = { ...meta, fingerprint: localFingerprint };
    writeMeta(record.id, meta);
  }
  const decision = decideSync({
    meta,
    localFingerprint,
    localHasData: local.hasData,
    remote: remote && { fingerprint: fingerprintOf(remote.content), revision: remote.revision, hasData: remote.hasData },
  });

  const upload = async (content: T, baseRevision: number): Promise<SyncResult<T>> => {
    const sent = fingerprintOf(content);
    writeMeta(record.id, withSentFingerprint(readMeta(record.id), sent));
    try {
      const revision = await record.push(content, baseRevision);
      writeMeta(record.id, { revision, fingerprint: sent });
      return { action: 'uploaded' };
    } catch (err) {
      if (!(err instanceof RevisionConflictError) || isRetry) throw err;
      return syncRecord(record, err.remote as RemoteRecord<T> | null, true);
    }
  };

  if (decision === 'conflict' && remote) {
    return { action: 'conflict', conflict: { id: record.id, local: local.content, remote } };
  }
  if (decision === 'upload') return upload(local.content, remote?.revision ?? 0);
  if (!remote) return { action: 'none' };

  if (decision === 'download') {
    record.writeLocal(remote.content, remote);
  }
  // A legacy copy is not yet a record of its own in the cloud, so save it as one
  if (remote.legacy) return upload(record.readLocal(remote).content, remote.revision);

  if (decision === 'download' || decision === 'adopt') {
    writeMeta(record.id, { revision: remote.revision, fingerprint: fingerprintOf(remote.content) });
  }
  return decision === 'download' ? { action: 'downloaded', updatedBy: remote.updatedBy } : { action: 'none' };
}
