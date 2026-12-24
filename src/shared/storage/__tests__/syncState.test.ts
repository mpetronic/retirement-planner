import { describe, it, expect } from 'vitest';
import { decideSync, fingerprint, withSentFingerprint, SyncDecisionInput } from '../sync/syncState';

const remote = (print: string, revision: number, hasData = true) => ({ fingerprint: print, revision, hasData });

const decide = (over: Partial<SyncDecisionInput>) =>
  decideSync({
    meta: { revision: 2, fingerprint: 'seen' },
    localFingerprint: 'seen',
    localHasData: true,
    remote: remote('seen', 2),
    ...over,
  });

describe('decideSync', () => {
  it.each([
    ['nothing changed', {}, 'none'],
    ['only this browser changed', { localFingerprint: 'mine' }, 'upload'],
    ['only the cloud changed', { remote: remote('theirs', 3) }, 'download'],
    ['both reached the same content', { localFingerprint: 'x', remote: remote('x', 3) }, 'adopt'],
    ['both changed differently', { localFingerprint: 'mine', remote: remote('theirs', 3) }, 'conflict'],
    ['there is no cloud copy', { remote: null }, 'upload'],
    ['neither side has anything', { remote: null, localHasData: false }, 'none'],
    ['this browser is empty', { localHasData: false, remote: remote('theirs', 3) }, 'download'],
    ['the cloud copy is empty', { localFingerprint: 'mine', remote: remote('blank', 3, false) }, 'upload'],
  ])('when %s', (_name, over, expected) => {
    expect(decide(over as Partial<SyncDecisionInput>)).toBe(expected);
  });

  it('asks rather than overwrites when this browser has never synced', () => {
    expect(
      decide({ meta: { revision: null, fingerprint: null }, localFingerprint: 'mine', remote: remote('theirs', 0) })
    ).toBe('conflict');
  });

  it('recognizes its own earlier upload whose reply was lost', () => {
    const meta = withSentFingerprint(withSentFingerprint({ revision: 2, fingerprint: 'seen' }, 'first'), 'second');
    expect(decide({ meta, localFingerprint: 'second', remote: remote('first', 3) })).toBe('upload');
  });
});

describe('fingerprint', () => {
  it('ignores key order and undefined fields', () => {
    expect(fingerprint({ a: 1, b: { c: 2, d: 3 } })).toBe(fingerprint({ b: { d: 3, c: 2 }, a: 1, e: undefined }));
  });

  it('differs when a value or array order differs', () => {
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
    expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]));
  });
});
