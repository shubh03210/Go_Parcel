// Conventional Commits check (TRD §6). The scope is optional; by convention it is the Plan task ID,
// e.g. `feat(P1-02): …`.
export const TYPES = Object.freeze([
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
]);

const HEADER = new RegExp(`^(${TYPES.join('|')})(\\([A-Za-z0-9._/-]+\\))?!?: \\S.*$`);
const MAX_HEADER = 100;

/** Returns null when the message is valid, otherwise a human-readable reason. */
export function checkCommitMessage(message) {
  const lines = message.split('\n').filter((l) => !l.startsWith('#'));
  const header = (lines[0] ?? '').trimEnd();
  // Git creates these itself; they are rewritten on squash merge anyway.
  if (/^(fixup|squash|amend)! /.test(header) || /^Merge /.test(header)) return null;
  if (!HEADER.test(header)) {
    return `"${header}" is not a Conventional Commit header: <type>(<scope>)?: <subject>, type one of ${TYPES.join(', ')}`;
  }
  if (header.length > MAX_HEADER)
    return `header is ${String(header.length)} characters (max ${String(MAX_HEADER)})`;
  if ((lines[1] ?? '').trim() !== '') return 'leave a blank line between the header and the body';
  return null;
}
