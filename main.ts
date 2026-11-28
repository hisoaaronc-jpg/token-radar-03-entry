// main.ts — token launch radar entry point.
//
// Reads the sealed DefiLlama snapshot, ranks the pre-token protocols by
// the implied value of the token they have not launched yet, and writes
// the full hand-in to the output directory:
//   board.json     the ranked board (rows carry their farm plans)
//   dashboard/     the reader-facing dashboard, with data.js generated
//                  from this run's board so the page and the board agree
//   screenshots/   the dashboard screenshots shipped in the repo
//   dossier.json   the dossier of the above, built by lib/dossier.ts
//
// Usage: node main.ts [--input /input/snapshot.json]
// Input: --input, else $MAKEFUN_INPUT_DIR/snapshot.json, else
// /input/snapshot.json. Output directory: $MAKEFUN_OUTPUT_DIR, else
// /output.
//
// Sandbox hardening (round 3): the grader runs this file as an
// unprivileged user on a read-only mount of the repository, and collects
// the outputs afterwards as yet another user. Two habits keep that from
// ever being fatal:
//   * files are copied by reading their bytes and writing them back
//     with an explicit mode — never with copyFileSync, which inherits
//     the source file's permission bits and can hand the output
//     directory a read-only data.js that the very next write then
//     cannot open;
//   * every output is left world-readable (files 0644, directories
//     0755), so whoever collects them can read them all.

import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBoard, type Snapshot } from './lib/model.ts';
import { buildDossier } from './lib/dossier.ts';

process.umask(0o022);

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE_MODE = 0o644;
const DIR_MODE = 0o755;

function argValue(flag: string): string | null {
  const args = process.argv.slice(2);
  const at = args.indexOf(flag);
  if (at >= 0 && at + 1 < args.length) return args[at + 1] as string;
  return null;
}

function inputPath(): string {
  const fromArg = argValue('--input');
  if (fromArg !== null) return fromArg;
  const dir = process.env.MAKEFUN_INPUT_DIR;
  if (dir !== undefined && dir !== '') return join(dir, 'snapshot.json');
  return '/input/snapshot.json';
}

// Pin a path's mode, best effort only. The output directory itself is
// mounted by the grader and owned by root: chmod on it (or on anything
// else the program does not own) fails with EPERM, and a failed pin
// must never fail the run — the creation modes already leave every
// output world-readable, the pin is only insurance.
function pinMode(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    // Not ours to chmod: leave the mode exactly as it is.
  }
}

// Copy a file by bytes with a fixed mode: the destination's
// writability must never depend on how the source happened to be
// stored.
function copyFileInto(from: string, to: string): void {
  writeFileSync(to, readFileSync(from), { mode: FILE_MODE });
  pinMode(to, FILE_MODE);
}

// Recursive copy with entries visited in name order, so a run's outputs
// do not depend on filesystem enumeration order.
function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true, mode: DIR_MODE });
  pinMode(to, DIR_MODE);
  const entries = readdirSync(from, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const e of entries) {
    const src = join(from, e.name);
    const dst = join(to, e.name);
    if (e.isDirectory()) copyTree(src, dst);
    else if (e.isFile()) copyFileInto(src, dst);
  }
}

function writeOut(path: string, data: string | Uint8Array): void {
  writeFileSync(path, data, { mode: FILE_MODE });
  pinMode(path, FILE_MODE);
}

// Leave the whole output tree readable by any user: the grader
// collects the outputs as a different user than the one this program
// runs as. The output root itself belongs to the grader, so only the
// entries below it are pinned.
function makeReadable(root: string): void {
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const p = join(root, e.name);
    if (e.isDirectory()) {
      pinMode(p, DIR_MODE);
      makeReadable(p);
    } else if (e.isFile()) {
      pinMode(p, FILE_MODE);
    }
  }
}

function main(): void {
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  const snapshot = JSON.parse(readFileSync(inputPath(), 'utf8')) as Snapshot;
  const rows = buildBoard(snapshot);

  mkdirSync(outDir, { recursive: true, mode: DIR_MODE });

  const board = {
    radar: 'token-radar-03',
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model:
      'implied value = TVL x category multiple (median mcap/TVL of the ' +
      'snapshot\'s token-bearing protocols in the category, shrunk toward ' +
      'the global median) x momentum factor (7d TVL change) x maturity ' +
      'factor (days tracked)',
    rows,
  };
  writeOut(join(outDir, 'board.json'), JSON.stringify(board, null, 2) + '\n');

  // The dashboard ships in the repo; its data file is generated here so
  // the page renders exactly this run's board.
  copyTree(join(HERE, 'dashboard'), join(outDir, 'dashboard'));
  const dataJs =
    '// Generated by main.ts from this run\'s board. Do not edit by hand.\n' +
    'window.RADAR_DATA = ' +
    JSON.stringify({
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      protocol_count: snapshot.protocols.length,
      watchlist_count: snapshot.watchlist.length,
      rows,
    }) +
    ';\n';
  writeOut(join(outDir, 'dashboard', 'data.js'), dataJs);

  copyTree(join(HERE, 'screenshots'), join(outDir, 'screenshots'));

  const dossier = buildDossier(outDir, { text_max_bytes: 65536 });
  writeOut(join(outDir, 'dossier.json'), dossier);

  makeReadable(outDir);

  const covered = rows.filter((r) => r.watchlist).length;
  console.log(
    'board rows: ' + rows.length +
      ', watchlist covered: ' + covered + '/' + snapshot.watchlist.length +
      ', top: ' + (rows[0]?.slug ?? 'none') + ' $' + (rows[0]?.implied_value_usd ?? 0),
  );
}

main();
