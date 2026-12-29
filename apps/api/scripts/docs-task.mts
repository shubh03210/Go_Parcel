// Prints only the approved-document lines a plan task needs, so an agent reads ~100 lines instead of whole documents.
//   pnpm docs:task P4-03            plan row, phase gate, and every spec line that names the task (with its heading)
//   pnpm docs:task OP-6 marketplace  one open point (or any term) in one spec
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Piping into `head` closes stdout early; stop quietly instead of throwing EPIPE.
process.stdout.on('error', () => process.exit(0));
const say = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

const [term, onlySpec] = process.argv.slice(2);
if (term === undefined) {
  process.stderr.write('usage: pnpm docs:task <task id | term> [module spec name]\n');
  process.exit(1);
}
const root = join(import.meta.dirname, '..', '..', '..', 'docs', 'approved');
const plan = join(root, 'planning', 'GOPARCEL_IMPLEMENTATION_PLAN.md');
const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whole-token match: P4-01 must not match P4-010, OP-1 must not match OP-12.
const pattern = new RegExp(`(^|[^A-Za-z0-9-])${escaped}(?![0-9a-z])`);
const clip = (line: string): string => (line.length > 600 ? `${line.slice(0, 600)} …` : line);

function matches(file: string, label: string): void {
  const lines = readFileSync(file, 'utf8').split('\n');
  let heading = '';
  let printedHeading = '';
  const out: string[] = [];
  lines.forEach((line, index) => {
    if (/^#{1,4} /.test(line)) heading = line;
    if (!pattern.test(line)) return;
    if (heading !== printedHeading) {
      out.push(`  ${heading}`);
      printedHeading = heading;
    }
    out.push(`    L${index + 1}: ${clip(line)}`);
  });
  if (out.length > 0) say(`\n== ${label}\n${out.join('\n')}`);
}

if (onlySpec === undefined) {
  const planText = readFileSync(plan, 'utf8').split('\n');
  const phase = /^P(\d+)-/.exec(term)?.[1];
  if (phase !== undefined) {
    const start = planText.findIndex((l) => l.startsWith(`### P${phase} `));
    const gate = planText.slice(start, start + 6).find((l) => l.startsWith('**Gate:**'));
    say(`== Plan ${planText[start] ?? ''}`);
    if (gate !== undefined) say(clip(gate));
  }
  matches(plan, 'Implementation Plan');
}
const modules = join(root, 'modules');
for (const name of readdirSync(modules).filter((f) => f.endsWith('.md'))) {
  if (onlySpec !== undefined && name !== `${onlySpec}.md`) continue;
  matches(join(modules, name), `modules/${name}`);
}
if (onlySpec === undefined) {
  for (const doc of [
    'architecture/GOPARCEL_ARCHITECTURE.md',
    'architecture/GOPARCEL_DATABASE_SCHEMA.md',
    'ux/GOPARCEL_APP_FLOW.md',
  ]) {
    matches(join(root, doc), doc);
  }
}
say('\nOpen the cited sections with: sed -n "<start>,<end>p" <file>  (line numbers above)');
