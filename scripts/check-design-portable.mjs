#!/usr/bin/env node
// docs/design/guidelines/ holds the design rules shared with other projects, so it must not
// depend on this project: no project name, repository path, decision number or project screen, and
// no link that leaves the folder (other than an external URL). docs/design/README.md explains the
// split; project-specific values go to docs/design/silverbox.md.
// Usage: node scripts/check-design-portable.mjs [guidelinesDir]   (exit 1 with a fix hint per hit)
import console from 'node:console';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** words that tie a text to this project; edit this list when copying the check to another project */
export const FORBIDDEN = [
  { re: /silver[- ]?box/i, what: 'the project name' },
  { re: /render[- ]?riff|\bui-lab\b/i, what: "another project's name" },
  {
    re: /(?:^|[\s`(])(?:src|shared|scripts|bin|test-assets)\//,
    what: 'a repository path',
  },
  { re: /docs\/(?:decisions|plans|spec)\b/, what: 'a project doc path' },
  { re: /決定\s*0\d{3}|decision\s+0\d{3}/i, what: 'a decision number' },
  { re: /--sb-/, what: "the project's own token prefix" },
];

const LINK_RE = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.md')) out.push(p);
  }
  return out;
}

/** violations in `dir` (each line says the file, the line and how to fix it) */
export function designPortableViolations(dir) {
  const root = resolve(dir);
  if (!existsSync(root)) return [`${dir}: missing. docs/design/README.md describes the folder.`];
  const violations = [];
  for (const file of walk(root)) {
    const rel = relative(process.cwd(), file);
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const { re, what } of FORBIDDEN)
        if (re.test(line))
          violations.push(
            `${rel}:${i + 1}: ${what} (${line.match(re)[0].trim()}) -> move this to the project's own file (docs/design/silverbox.md), or write the rule without it`,
          );
      for (const m of line.matchAll(LINK_RE)) {
        const href = m[1];
        if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) continue;
        const target = resolve(dirname(file), href.split('#')[0]);
        if (target !== root && !target.startsWith(root + sep))
          violations.push(
            `${rel}:${i + 1}: link leaves the guidelines folder (${href}) -> link only inside the folder or to an external URL; put the reference in docs/design/silverbox.md`,
          );
        else if (!existsSync(target))
          violations.push(`${rel}:${i + 1}: broken link (${href}) -> fix the path`);
      }
    });
  }
  return violations;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? 'docs/design/guidelines';
  const v = designPortableViolations(dir);
  for (const line of v) console.log(line);
  if (v.length) process.exit(1);
  console.log('design guidelines are portable: ok');
}
