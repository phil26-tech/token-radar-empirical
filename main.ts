// Token Launch Radar entrypoint (Node 22, standard library only, deterministic).
// Reads /input/snapshot.json (or --input <file|dir>), runs the Empirical Bayes peer-calibrated
// valuation model in lib/model.ts, writes /output/board.json and /output/data.js, copies
// dashboard/ and screenshots/ into /output, and writes /output/dossier.json via buildDossier.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadar, parseSnapshot, validateBoard } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;

function readArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${flag}`);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${flag}=`));
  return eq ? eq.slice(flag.length + 3) : fallback;
}

function copyFlatDir(srcDir: string, dstDir: string): string[] {
  if (!existsSync(srcDir)) return [];
  mkdirSync(dstDir, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(srcDir).sort()) {
    if (name.startsWith('.')) continue;
    const src = join(srcDir, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(dstDir, name));
    copied.push(name);
  }
  return copied;
}

const inputArg = readArg('input', '/input');
const inputPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
const outDir = readArg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputPath, 'utf8'));
const dataset = buildRadar(snapshot);
const err = validateBoard(dataset.rows, snapshot);
if (err !== null) {
  process.stderr.write(`token-radar validation error: ${err}\n`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: dataset.rows })}\n`);
writeFileSync(join(outDir, 'data.js'), `window.RADAR_DATA=${JSON.stringify(dataset)};\n`);

const dashFiles = copyFlatDir(join(ROOT, 'dashboard'), join(outDir, 'dashboard'));
const shotFiles = copyFlatDir(join(ROOT, 'screenshots'), join(outDir, 'screenshots'));

if (shotFiles.length >= 3) {
  const dossier = buildDossier(outDir, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: { max: 4, max_bytes: 524_288 },
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  });
  writeFileSync(join(outDir, 'dossier.json'), dossier);
}

process.stdout.write(
  `token-radar: ranked ${dataset.rows.length} pre-token protocols (${dataset.summary.watchlist_count} watchlist + ${dataset.summary.early_count} early), calibrated on ${dataset.summary.live_peer_count} live peers, copied ${dashFiles.length} dashboard & ${shotFiles.length} screenshot files.\n`,
);
