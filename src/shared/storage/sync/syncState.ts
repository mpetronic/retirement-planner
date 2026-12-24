/** Pure rules for deciding how a locally held record and its cloud copy are brought together. */

/** What this browser knows about the last time a record matched the cloud. */
export interface SyncMeta {
  /** Cloud revision last seen, or null if this browser has never synced the record. */
  revision: number | null;
  fingerprint: string | null;
  /** Recent uploads whose answers have not arrived, so a lost reply is not read as a conflict. */
  sentFingerprints?: string[];
}

/** Closing a page can send a second upload while the first is still unanswered. */
const SENT_HISTORY_LENGTH = 4;

export function withSentFingerprint(meta: SyncMeta, sent: string): SyncMeta {
  const earlier = (meta.sentFingerprints ?? []).filter((f) => f !== sent);
  return { ...meta, sentFingerprints: [...earlier, sent].slice(-SENT_HISTORY_LENGTH) };
}

export type SyncDecision = 'none' | 'upload' | 'download' | 'adopt' | 'conflict';

export interface SyncDecisionInput {
  meta: SyncMeta;
  localFingerprint: string;
  localHasData: boolean;
  remote: { fingerprint: string; revision: number; hasData: boolean } | null;
}

export function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const fields = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${fields.join(',')}}`;
}

/** A short, key-order independent hash of a record's content (cyrb53). */
export function fingerprint(value: unknown): string {
  const text = stableStringify(value);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}

export function decideSync({ meta, localFingerprint, localHasData, remote }: SyncDecisionInput): SyncDecision {
  if (!remote) return localHasData ? 'upload' : 'none';
  if (!localHasData) return remote.hasData ? 'download' : 'none';
  if (localFingerprint === remote.fingerprint) {
    return meta.revision === remote.revision && meta.fingerprint === localFingerprint ? 'none' : 'adopt';
  }
  if (!remote.hasData) return 'upload';
  // The cloud holds what this browser last sent: only the reply was lost
  if (meta.sentFingerprints?.includes(remote.fingerprint) && remote.revision > (meta.revision ?? 0)) return 'upload';
  if (meta.revision === null) return 'conflict';

  const hasUnsavedChanges = localFingerprint !== meta.fingerprint;
  if (!hasUnsavedChanges) return 'download';
  return remote.revision === meta.revision ? 'upload' : 'conflict';
}
