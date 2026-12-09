import { describe, expect, it } from 'vitest';
import { checkCommitMessage } from '../commit-msg.js';

describe('Conventional Commits (TRD §6)', () => {
  it.each([
    'feat(P1-02): lint, formatting and module boundary rules',
    'fix: handle an empty outbox batch',
    'docs: approve foundation-spike outcomes (Spike Report v1.0)',
    'refactor(money)!: rename posting rule E4f',
    'feat(P1-02): subject\n\nbody text\n\nCo-Authored-By: someone',
    'fixup! feat(P1-02): subject',
    'Merge branch main into feat/P1-02-lint-boundaries',
    '# a comment line git strips\nchore: tidy',
  ])('accepts %j', (msg) => {
    expect(checkCommitMessage(msg)).toBeNull();
  });

  it.each([
    ['added lint', /not a Conventional Commit header/],
    ['feature: add lint', /not a Conventional Commit header/],
    ['feat:missing space', /not a Conventional Commit header/],
    ['feat(P1-02): ', /not a Conventional Commit header/],
    [`feat: ${'x'.repeat(100)}`, /max 100/],
    ['feat: subject\nbody without blank line', /blank line/],
  ])('rejects %j', (msg, reason) => {
    expect(checkCommitMessage(msg)).toMatch(reason);
  });
});
