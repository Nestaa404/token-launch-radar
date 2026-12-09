// Token Radar v4 entry point.
//
// Reads the sealed snapshot (default /input/snapshot.json, or
// --input <file|dir>), fits the radar-4 model in lib/model.ts at run
// time, and writes the run's outputs:
//
//   board.json    the ranked board (rows sorted by expected value)
//   data.js       the dashboard's dataset, beside the page
//   dashboard/    this repository's static page, copied across
//   screenshots/  the three dashboard screenshots, copied across
//   dossier.json  buildDossier over the output, written last
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for
// /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input snapshot.json
//
// Node 22 standard library only; erasable TypeScript, no build step.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const TEXT_MAX_BYTES = 65536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 512 * 1024 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4 * 1024 * 1024 };

function argValue(name: string, fallback: string): string {
  const args = process.argv.slice(2);
  const at = args.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < args.length) return args[at + 1]!;
  const prefixed = args.find((a) => a.startsWith(`--${name}=`));
  if (prefixed) return prefixed.slice(name.length + 3);
  return fallback;
}

function copyTree(from: string, to: string): string[] {
  mkdirSync(to, { recursive: true });
  const names: string[] = [];
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    copyFileSync(join(from, entry.name), join(to, entry.name));
    names.push(entry.name);
  }
  return names.sort();
}

function main(): number {
  const here = dirname(fileURLToPath(import.meta.url));
  const inputArg = argValue('input', '/input');
  const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
  if (!existsSync(inputFile)) {
    process.stderr.write(
      `token radar: no snapshot at ${inputFile} — pass --input <snapshot.json|directory> or mount the sealed /input\n`,
    );
    return 1;
  }
  const out = argValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

  const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
  const { board, radar } = buildRadar(snapshot);
  const issue = boardIssue(board, snapshot);
  if (issue !== null) {
    process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
    return 1;
  }

  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
  writeFileSync(join(out, 'data.js'), dataScript(radar));

  const dashFiles = copyTree(join(here, 'dashboard'), join(out, 'dashboard'));
  const shots = copyTree(join(here, 'screenshots'), join(out, 'screenshots'));
  if (shots.length !== 3) {
    process.stderr.write(
      `token radar: screenshots/ holds ${shots.length} image(s) — hand in 3: the cover, a detail view and a filtered view\n`,
    );
    return 1;
  }

  // The dossier is written last: the scorer rebuilds it from this
  // output directory and compares bytes.
  writeFileSync(
    join(out, 'dossier.json'),
    buildDossier(out, {
      text_max_bytes: TEXT_MAX_BYTES,
      screenshots: SCREENSHOT_CAPS,
      dashboard: DASHBOARD_CAPS,
    }),
  );

  const v = radar.validation.value;
  const o = radar.validation.odds.logit!;
  process.stdout.write(
    `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ` +
      `${board.length} rows ranked by expected value (checksum ${radar.totals.checksum})\n` +
      `token radar: held-out median |log error| radar-4 vs v3 k=20 — time-split ` +
      `${v.winner!.time.toFixed(4)} vs ${v.bench!.time.toFixed(4)}, five-fold ` +
      `${v.winner!.cv11.toFixed(4)} vs ${v.bench!.cv11.toFixed(4)}, repeats ` +
      `${v.winner!.repeats.toFixed(4)} vs ${v.bench!.repeats.toFixed(4)}\n` +
      `token radar: odds logit on ${radar.ledger.oddsUniverse} screened — CV AUC ${o.cv11.auc.toFixed(3)}, Brier ${o.cv11.brier.toFixed(3)}\n` +
      `token radar: wrote board.json, data.js, dashboard/ (${dashFiles.length} files), ` +
      `screenshots/ (${shots.length} images) and dossier.json under ${out}\n`,
  );
  return 0;
}

process.exitCode = main();
