/**
 * 验收已发布的 zyincome Release：12 个资产齐全、清单版本一致、清单里的每个 url 都能 HEAD 200。
 *
 * 用法：
 *   node desktop/scripts/verify-release.mjs 1.0.0
 *   node desktop/scripts/verify-release.mjs 1.0.0 1500385678/zyincome
 */
import assert from "node:assert/strict";

const version = (process.argv[2] || "").replace(/^v/, "");
const repo = process.argv[3] || "1500385678/zyincome";
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("Usage: node verify-release.mjs <x.y.z> [owner/repo]");
  process.exit(1);
}

const api = `https://api.github.com/repos/${repo}/releases/tags/v${version}`;
const res = await fetch(api, { headers: { "User-Agent": "zyincome-release-verify" } });
if (!res.ok) {
  console.error(`release v${version} not found on ${repo}: HTTP ${res.status}`);
  process.exit(1);
}
const rel = await res.json();
const names = rel.assets.map((a) => a.name).sort();
console.log(`release v${version}: draft=${rel.draft} prerelease=${rel.prerelease} assets=${names.length}`);

const expected = [
  `zyincome-Setup-${version}.exe`,
  `zyincome-Setup-${version}.exe.blockmap`,
  "latest.yml",
  `zyincome-${version}-mac-arm64.dmg`,
  `zyincome-${version}-mac-arm64.dmg.blockmap`,
  `zyincome-${version}-mac-arm64.zip`,
  `zyincome-${version}-mac-arm64.zip.blockmap`,
  `zyincome-${version}-mac-x64.dmg`,
  `zyincome-${version}-mac-x64.dmg.blockmap`,
  `zyincome-${version}-mac-x64.zip`,
  `zyincome-${version}-mac-x64.zip.blockmap`,
  "latest-mac.yml",
];
for (const name of expected) assert(names.includes(name), `missing asset: ${name} (got: ${names.join(", ")})`);
assert.equal(rel.draft, false, "release is still a draft");
console.log(names.join("\n"));

const base = `https://github.com/${repo}/releases/download/v${version}`;
for (const name of ["latest.yml", "latest-mac.yml"]) {
  const r = await fetch(`${base}/${name}`);
  assert.equal(r.status, 200, `manifest ${name} -> ${r.status}`);
  const text = await r.text();
  assert(text.includes(`version: ${version}`), `${name} version mismatch`);
  for (const m of text.matchAll(/url:\s*(\S+)/g)) {
    const h = await fetch(`${base}/${m[1]}`, { method: "HEAD", redirect: "follow" });
    assert.equal(h.status, 200, `HEAD ${m[1]} -> ${h.status}`);
  }
  console.log(`${name} OK (${text.split("\n").length} lines)`);
}
console.log("RELEASE_E2E_VERIFIED:", version);
