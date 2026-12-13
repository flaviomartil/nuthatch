"use strict";

// `nuthatch-indexer pm export <slug>`: downloads a prediction-market export (sealed Parquet
// segments) from the export host, verifies each segment's SHA-256 against the host's manifest, and
// writes the Parquet files to ./nuthatch-pm/<slug>/. It needs no nuthatch binary, so it runs on a
// clean machine with only node. It is an explicit command the person typed: nothing here runs at
// install time or sends anything but the GET requests for the manifest and the segments.
//
// Host layout (E1): <host>/<slug>/manifest.json, and each segment at <host>/<slug>/<segment name>.
// manifest.json: { "rows": N?, "table": "name"?, "segments": [{ "name", "sha256", "bytes"?, "rows"? }] }.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const DEFAULT_HOST = "https://data.nuthatch-indexer.com/pm";
const FEEDBACK = "Feedback: what was missing or wrong? https://github.com/nuthatch-org/nuthatch/issues/new";
const CONCURRENCY = 4;

const SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.parquet$/;
const SHA = /^[0-9a-f]{64}$/;

class ExportError extends Error {}

function parseManifest(text, slug) {
  let m;
  try {
    m = JSON.parse(text);
  } catch (e) {
    throw new ExportError(`manifest for ${slug} is not valid JSON: ${e.message}`);
  }
  if (!m || typeof m !== "object" || !Array.isArray(m.segments) || m.segments.length === 0) {
    throw new ExportError(`manifest for ${slug} lists no segments`);
  }
  const seen = new Set();
  for (const s of m.segments) {
    if (!s || typeof s.name !== "string" || !SEGMENT.test(s.name)) {
      throw new ExportError(`manifest for ${slug} has a segment with an unsafe or missing name`);
    }
    if (seen.has(s.name)) throw new ExportError(`manifest for ${slug} lists ${s.name} twice`);
    seen.add(s.name);
    if (typeof s.sha256 !== "string" || !SHA.test(s.sha256.toLowerCase())) {
      throw new ExportError(`manifest for ${slug}: ${s.name} has no valid SHA-256`);
    }
  }
  return m;
}

async function getText(url) {
  let res;
  try {
    res = await fetch(url, { redirect: "follow" });
  } catch (e) {
    throw new ExportError(`could not fetch ${url}: ${e.cause ? e.cause.message : e.message}`);
  }
  if (res.status === 404) throw new ExportError(`not found: ${url} (is the slug right?)`);
  if (!res.ok) throw new ExportError(`could not fetch ${url}: HTTP ${res.status}`);
  return res.text();
}

// Streams one segment to a temp file while hashing it, then renames it into place only if the
// digest matches. Never holds a segment in memory.
async function download(url, dest, expected) {
  let res;
  try {
    res = await fetch(url, { redirect: "follow" });
  } catch (e) {
    throw new ExportError(`could not fetch ${url}: ${e.cause ? e.cause.message : e.message}`);
  }
  if (!res.ok || !res.body) throw new ExportError(`could not fetch ${url}: HTTP ${res.status}`);
  const tmp = `${dest}.partial`;
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  const body = Readable.fromWeb(res.body);
  body.on("data", (chunk) => {
    hash.update(chunk);
    bytes += chunk.length;
  });
  try {
    await pipeline(body, fs.createWriteStream(tmp));
    const actual = hash.digest("hex");
    if (actual !== expected.toLowerCase()) {
      throw new ExportError(`${path.basename(dest)} is ${actual}, but the manifest says ${expected}; refusing to keep it`);
    }
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    if (e instanceof ExportError) throw e;
    throw new ExportError(`could not download ${url}: ${e.message}`);
  }
  return bytes;
}

async function exportMarket(slug, opts) {
  if (!SLUG.test(slug)) throw new ExportError(`"${slug}" is not a market slug (lowercase letters, digits and hyphens)`);
  const host = (opts.host || DEFAULT_HOST).replace(/\/+$/, "");
  const base = `${host}/${slug}`;
  const manifest = parseManifest(await getText(`${base}/manifest.json`), slug);

  const outDir = path.resolve(opts.out || path.join("nuthatch-pm", slug));
  fs.mkdirSync(outDir, { recursive: true });

  const queue = manifest.segments.slice();
  let total = 0;
  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      total += await download(`${base}/${s.name}`, path.join(outDir, s.name), s.sha256);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, manifest.segments.length) }, worker));

  const perSegment = manifest.segments.map((s) => s.rows);
  const rows = Number.isSafeInteger(manifest.rows)
    ? manifest.rows
    : perSegment.every(Number.isSafeInteger) ? perSegment.reduce((a, b) => a + b, 0) : null;
  return { outDir, rows, bytes: total, files: manifest.segments.length, table: manifest.table };
}

function sampleQueries(outDir, table) {
  const src = `read_parquet('${outDir.replace(/'/g, "''")}/*.parquet')`;
  const label = table ? ` (table ${table})` : "";
  return [
    `SELECT count(*) FROM ${src};`,
    `SELECT * FROM ${src} LIMIT 10;`,
    `DESCRIBE SELECT * FROM ${src};`,
  ].map((q, i) => `  ${i + 1}. ${q}`).concat(label ? [`  ${label.trim()}`] : []);
}

async function main(args, env) {
  const rest = args.slice();
  let host = env.NUTHATCH_PM_HOST;
  let out;
  const positional = [];
  while (rest.length) {
    const a = rest.shift();
    if (a === "--host") host = rest.shift();
    else if (a === "--out") out = rest.shift();
    else positional.push(a);
  }
  if (positional.length !== 1) throw new ExportError("usage: nuthatch-indexer pm export <slug> [--out DIR] [--host URL]");
  const started = Date.now();
  const r = await exportMarket(positional[0], { host, out });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const lines = [
    `Exported ${r.files} segment${r.files === 1 ? "" : "s"} (${(r.bytes / 1048576).toFixed(1)} MiB, sha256 verified) to ${r.outDir} in ${secs}s`,
    `Rows: ${r.rows === null ? "unknown (the manifest carries no row count)" : r.rows}`,
    "Sample queries (DuckDB, or `nuthatch sql`):",
    ...sampleQueries(r.outDir, r.table),
    FEEDBACK,
  ];
  process.stdout.write(lines.join("\n") + "\n");
}

function run(args) {
  main(args, process.env).catch((e) => {
    if (!(e instanceof ExportError)) throw e;
    process.stderr.write(`nuthatch (npm): pm export: ${e.message}\n`);
    process.exit(1);
  });
}

module.exports = { run, exportMarket, parseManifest, DEFAULT_HOST };
