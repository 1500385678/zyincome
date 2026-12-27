/**
 * 发布 zyincome Desktop 整包更新到 GitHub Releases（1500385678/zyincome）。
 *
 * 用法（在 desktop 目录下）：
 *   node scripts/release.mjs                  # 按当前系统自动补丁版本 +1、构建并发布
 *   node scripts/release.mjs --win            # 构建 Windows NSIS 安装包
 *   node scripts/release.mjs --mac            # 构建 macOS DMG + ZIP（需在 macOS 上运行）
 *   node scripts/release.mjs --arch arm64     # 指定架构（x64 / arm64）
 *   node scripts/release.mjs --no-bump        # 不升版本（重发当前版本）
 *   node scripts/release.mjs --no-publish     # 只构建，不上传
 *
 * 说明：正式的双平台发布走 .github/workflows/release-desktop.yml（打 v* 标签触发）。
 * 本脚本用于本机单平台构建/上传。构建前需要先准备好 desktop/runtime/backend
 * （Windows: scripts/build-backend.ps1；macOS: scripts/build-backend-mac.sh）。
 *
 * 凭据：优先环境变量 GH_TOKEN；没有就通过 `git credential fill` 从本机 Git 凭据管理器取
 * （不会打印令牌）。上传由 electron-builder 的 github publisher 完成（owner/repo 见 package.json）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(HERE, "..");
const PKG_FILE = path.join(DESKTOP_DIR, "package.json");
const rawArgs = process.argv.slice(2);
const argv = new Set(rawArgs);
const noBump = argv.has("--no-bump");
const noPublish = argv.has("--no-publish");
const targetPlatform = argv.has("--mac")
  ? "darwin"
  : argv.has("--win")
    ? "win32"
    : process.platform === "darwin"
      ? "darwin"
      : "win32";
const archIdx = rawArgs.indexOf("--arch");
const targetArch = archIdx >= 0 && rawArgs[archIdx + 1] ? rawArgs[archIdx + 1] : "";

function bumpPatch(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version || ""));
  if (!m) throw new Error(`当前版本号不是 x.y.z 形式：${version}`);
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

function getToken() {
  if (process.env.GH_TOKEN && process.env.GH_TOKEN.trim()) return process.env.GH_TOKEN.trim();
  const res = spawnSync("git", ["credential", "fill"], {
    cwd: DESKTOP_DIR,
    input: "protocol=https\nhost=github.com\n\n",
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    windowsHide: true,
  });
  if (res.status !== 0) throw new Error("无法从 git 凭据管理器取到 GitHub 凭据（可设置环境变量 GH_TOKEN）");
  const line = String(res.stdout || "")
    .split(/\r?\n/)
    .find((l) => l.startsWith("password="));
  const token = line ? line.slice("password=".length).trim() : "";
  if (!token) throw new Error("git 凭据里没有 password（可设置环境变量 GH_TOKEN）");
  return token;
}

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, { stdio: "inherit", ...options });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(" ")} 退出码 ${res.status}`);
}

// 0. 后端运行时检查：打包前必须存在
const runtimeDir = path.join(DESKTOP_DIR, "runtime", "backend");
const runtimeReady =
  targetPlatform === "win32"
    ? fs.existsSync(path.join(runtimeDir, "python.exe"))
    : fs.existsSync(path.join(runtimeDir, "python", "bin"));
if (!runtimeReady) {
  throw new Error(
    targetPlatform === "win32"
      ? "缺少 desktop/runtime/backend：请先在仓库根构建前端 (cd frontend && npm ci && npm run build)，再运行 npm run runtime:win"
      : "缺少 desktop/runtime/backend：请先在仓库根构建前端 (cd frontend && npm ci && npm run build)，再运行 bash scripts/build-backend-mac.sh",
  );
}

// 1. 版本号
const pkg = JSON.parse(fs.readFileSync(PKG_FILE, "utf8"));
if (!noBump) {
  pkg.version = bumpPatch(pkg.version);
  fs.writeFileSync(PKG_FILE, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  console.log(`[release] version -> ${pkg.version}`);
}
const version = pkg.version;
console.log(
  `[release] zyincome Desktop v${version}  platform=${targetPlatform}${targetArch ? ` arch=${targetArch}` : ""}  publish=${noPublish ? "no" : "yes"}`,
);

// 2. electron-builder CLI
const ebPkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, "node_modules", "electron-builder", "package.json"), "utf8"));
const binRel = typeof ebPkg.bin === "string" ? ebPkg.bin : ebPkg.bin["electron-builder"];
const cli = path.join(DESKTOP_DIR, "node_modules", "electron-builder", binRel);

const env = { ...process.env };
if (!noPublish) env.GH_TOKEN = getToken();
// 无代码签名证书时不自动探测钥匙串/证书（macOS 由 after-pack.mjs 执行 ad-hoc 签名）
if (!env.CSC_LINK && !env.CSC_NAME) env.CSC_IDENTITY_AUTO_DISCOVERY = "false";

const builderArgs = [cli];
if (targetPlatform === "darwin") {
  builderArgs.push("--mac", "dmg", "zip");
} else {
  builderArgs.push("--win", "nsis");
}
if (targetArch === "arm64") builderArgs.push("--arm64");
else if (targetArch === "x64") builderArgs.push("--x64");
builderArgs.push("--publish", noPublish ? "never" : "always");

run(process.execPath, builderArgs, {
  cwd: DESKTOP_DIR,
  env,
});

const publisher = pkg.build?.publish?.[0] || {};
console.log(
  noPublish
    ? `[release] 构建完成：${path.join(DESKTOP_DIR, "dist")}（未发布）`
    : `[release] 已发布：https://github.com/${publisher.owner}/${publisher.repo}/releases/tag/v${version}`,
);
