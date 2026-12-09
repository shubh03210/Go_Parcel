#!/usr/bin/env node
// Checks module boundaries (architecture §6.2, §6.3) for the workspace in the current directory.
// Usage: goparcel-boundaries <dir> [<dir> …]   e.g. `goparcel-boundaries src`
import { runBoundaries } from '../cruise.js';

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  process.stderr.write('usage: goparcel-boundaries <dir> [<dir> …]\n');
  process.exit(2);
}

const { output, exitCode } = await runBoundaries(dirs);
if (output) process.stdout.write(output);
process.exitCode = exitCode;
