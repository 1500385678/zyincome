/**
 * 生成 / 合并 electron-updater 所需的 latest.yml（Windows）与 latest-mac.yml（macOS arm64 + x64）。
 *
 * 用法：
 *   node desktop/scripts/gen-update-yml.mjs --platform win --version 1.0.0 --dir desktop/dist --out win-out/latest.yml
 *   node desktop/scripts/gen-update-yml.mjs --platform mac --version 1.0.0 --dir mac-out --out mac-out/latest-mac.yml
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
function getArg(flag, fallback = "") {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const platform = getArg("--platform");
const version = getArg("--version");
const dir = path.resolve(getArg("--dir", "."));
const outFile = path.resolve(getArg("--out", path.join(dir, platform === "mac" ? "latest-mac.yml" : "latest.yml")));

if (!platform || !version) {
  console.error("Usage: gen-update-yml.mjs --platform <win|mac> --version <x.y.z> --dir <dir> --out <file>");
  process.exit(1);
}

function sha512Base64(filePath) {
  const hash = createHash("sha512");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("base64");
}

function fileMeta(fileName) {
  const fullPath = path.join(dir, fileName);
  const stat = fs.statSync(fullPath);
  const blockmapPath = `${fullPath}.blockmap`;
  const entry = {
    url: fileName,
    sha512: sha512Base64(fullPath),
    size: stat.size,
  };
  if (fs.existsSync(blockmapPath)) {
    entry.blockMapSize = fs.statSync(blockmapPath).size;
  }
  return entry;
}

const entries = fs.readdirSync(dir).sort();
let files = [];

if (platform === "win") {
  const exes = entries.filter((f) => f.endsWith(".exe") && !f.endsWith(".blockmap"));
  if (!exes.length) throw new Error(`No .exe installer found in ${dir}`);
  files = exes.map((f) => ({ ...fileMeta(f), isAdminRightsRequired: false }));
} else if (platform === "mac") {
  // zip 放前面（electron-updater MacUpdater 优先消费 zip），再附 dmg
  const zips = entries.filter((f) => f.endsWith(".zip") && !f.endsWith(".blockmap"));
  const dmgs = entries.filter((f) => f.endsWith(".dmg") && !f.endsWith(".blockmap"));
  const ordered = [...zips, ...dmgs];
  if (!ordered.length) throw new Error(`No .zip/.dmg artifacts found in ${dir}`);
  files = ordered.map((f) => fileMeta(f));
} else {
  throw new Error(`Unsupported platform: ${platform}`);
}

const primary = files[0];
const releaseDate = new Date().toISOString();
const lines = [
  `version: ${version}`,
  "files:",
  ...files.flatMap((f) => {
    const out = [
      `  - url: ${f.url}`,
      `    sha512: ${f.sha512}`,
      `    size: ${f.size}`,
    ];
    if (f.blockMapSize !== undefined) out.push(`    blockMapSize: ${f.blockMapSize}`);
    if (f.isAdminRightsRequired !== undefined) out.push(`    isAdminRightsRequired: ${f.isAdminRightsRequired}`);
    return out;
  }),
  `path: ${primary.url}`,
  `sha512: ${primary.sha512}`,
  `releaseDate: '${releaseDate}'`,
  "",
];

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, lines.join("\n"), "utf8");
console.log(`[gen-update-yml] Wrote ${outFile} (${files.length} files, version=${version})`);
