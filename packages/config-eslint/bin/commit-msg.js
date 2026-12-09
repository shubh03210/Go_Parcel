#!/usr/bin/env node
// lefthook commit-msg hook: goparcel-commit-msg <path to COMMIT_EDITMSG>
import { readFileSync } from 'node:fs';
import { checkCommitMessage } from '../commit-msg.js';

const file = process.argv[2];
if (!file) {
  process.stderr.write('usage: goparcel-commit-msg <message file>\n');
  process.exit(2);
}
const problem = checkCommitMessage(readFileSync(file, 'utf8'));
if (problem) {
  process.stderr.write(
    `commit message rejected: ${problem}\n  example: feat(P1-02): add module boundary rules\n`,
  );
  process.exit(1);
}
