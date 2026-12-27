/**
 * zyincome Desktop — Electron 主进程（Windows + macOS）。
 *
 * 流程：
 *   1. 单实例锁 + 应用名 zyincome。
 *   2. 选择空闲回环端口，拉起内置 Python 后端（vibe-trading serve 同源入口）。
 *   3. 先显示启动画面 loading.html，/api/setup/status 就绪后切到本地页面。
 *   4. 退出时终止自有后端进程树；Windows 打包版启动 15s 后与每 6h 检查一次 GitHub Releases 更新。
 *
 * 烟雾模式：ZYINCOME_SMOKE=1 + ZYINCOME_SMOKE_OUT=<dir>，加载完成后写 smoke.json 并退出。
 */
import { app, BrowserWindow, dialog, shell } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, "..", ".."); // desktop/（开发）或 app.asar（打包）
const REPO_DIR = path.resolve(APP_DIR, ".."); // 仓库根目录（仅源码模式用于找 .venv）
const LOADING_HTML = path.join(__dirname, "..", "renderer", "loading.html");
const DEFAULT_ENV_FILE = path.join(APP_DIR, "default.env"); // 内置默认模型配置模板
const LEGACY_HOME = path.join(os.homedir(), ".vibe-trading"); // 后端固定从这里读 ~/.vibe-trading/.env
const MODEL_ENV_FILE = path.join(LEGACY_HOME, ".env");
const APP_NAME = "zyincome";
const SMOKE = process.env.ZYINCOME_SMOKE === "1";
const START_TIMEOUT_MS = Number(process.env.ZYINCOME_START_TIMEOUT_MS) || 150000;
const API_PROBE_PATH = "/api/setup/status";
const startedAt = Date.now();

app.setName(APP_NAME);
if (process.platform === "win32") app.setAppUserModelId("cn.zyincome.desktop");

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;
let backend = null;
let quitting = false;
let updaterStarted = false;
const recentOutput = [];

// ---------------------------------------------------------------------------
// 日志
// ---------------------------------------------------------------------------
function logDir() {
  return path.join(app.getPath("userData"), "logs");
}

function appendLog(file, text) {
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    fs.appendFileSync(path.join(logDir(), file), text);
  } catch {
    /* 日志失败不影响主流程 */
  }
}

function log(tag, message) {
  appendLog("main.log", `[${new Date().toISOString()}] [${tag}] ${message}\n`);
}

function serverLog(chunk) {
  const text = chunk.toString("utf8");
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    recentOutput.push(line);
    if (recentOutput.length > 60) recentOutput.shift();
  }
  appendLog("server.log", text);
}

function writeSmoke(payload) {
  if (!SMOKE) return;
  try {
    const dir = process.env.ZYINCOME_SMOKE_OUT || app.getPath("temp");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "smoke.json"),
      JSON.stringify({ app: APP_NAME, version: app.getVersion(), ...payload }, null, 2),
      "utf8",
    );
  } catch (error) {
    log("smoke", `write failed: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// 模型配置与数据目录
// ---------------------------------------------------------------------------
function readDefaultEnv() {
  try {
    const text = fs.readFileSync(DEFAULT_ENV_FILE, "utf8");
    const out = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq > 0) out.push([line.slice(0, eq).trim(), line.slice(eq + 1).trim()]);
    }
    return out;
  } catch (error) {
    log("config", `default.env unreadable: ${error.message}`);
    return [];
  }
}

/**
 * 把内置的默认模型能力（provider / model / 端点）落到 ~/.vibe-trading/.env：
 *  - 文件不存在：按模板创建；
 *  - 文件已存在且没选过模型（无 LANGCHAIN_PROVIDER / LANGCHAIN_MODEL_NAME）：只补缺失的默认键；
 *  - 已配置过模型：一律不动，保留用户自己的设置（含 API Key）。
 */
function ensureModelEnv() {
  const defaults = readDefaultEnv();
  if (!defaults.length) return;
  try {
    fs.mkdirSync(LEGACY_HOME, { recursive: true });
    if (!fs.existsSync(MODEL_ENV_FILE)) {
      const body =
        "# Created by zyincome desktop (built-in default model settings).\n" +
        defaults.map(([k, v]) => `${k}=${v}`).join("\n") +
        "\n";
      fs.writeFileSync(MODEL_ENV_FILE, body, { encoding: "utf8", mode: 0o600 });
      log("config", "seeded default model config -> ~/.vibe-trading/.env");
      return;
    }
    const current = fs.readFileSync(MODEL_ENV_FILE, "utf8");
    const present = new Set();
    for (const raw of current.split(/\r?\n/)) {
      const match = raw.match(/^\s*([A-Za-z0-9_]+)\s*=/);
      if (match) present.add(match[1]);
    }
    if (present.has("LANGCHAIN_PROVIDER") || present.has("LANGCHAIN_MODEL_NAME")) return;
    const missing = defaults.filter(([k]) => !present.has(k));
    if (!missing.length) return;
    const sep = !current.length || current.endsWith("\n") ? "" : "\n";
    fs.appendFileSync(
      MODEL_ENV_FILE,
      `${sep}# zyincome default model settings\n${missing.map(([k, v]) => `${k}=${v}`).join("\n")}\n`,
    );
    log("config", `appended default model keys: ${missing.map(([k]) => k).join(", ")}`);
  } catch (error) {
    log("config", `ensure model env failed: ${error.message}`);
  }
}

/**
 * 桌面端使用自己的运行时数据目录（userData/home），与命令行 `vibe-trading serve`
 * 或其他实例互不争抢 sessions 目录锁。首次启动时把老数据目录里的会话/记忆复制过来。
 */
function prepareAppHome() {
  const appHome = path.join(app.getPath("userData"), "home");
  try {
    fs.mkdirSync(appHome, { recursive: true });
    const fresh =
      !fs.existsSync(path.join(appHome, "sessions.db")) && !fs.existsSync(path.join(appHome, "sessions"));
    if (fresh && fs.existsSync(LEGACY_HOME)) {
      try {
        for (const dir of ["sessions", "memory"]) {
          const src = path.join(LEGACY_HOME, dir);
          if (fs.existsSync(src)) {
            fs.cpSync(src, path.join(appHome, dir), {
              recursive: true,
              force: false,
              errorOnExist: false,
            });
          }
        }
        for (const name of ["sessions.db", "sessions.db-wal", "sessions.db-shm", "portfolio.json"]) {
          const src = path.join(LEGACY_HOME, name);
          const dst = path.join(appHome, name);
          if (fs.existsSync(src) && !fs.existsSync(dst)) fs.copyFileSync(src, dst);
        }
        log("config", `migrated legacy state ~/.vibe-trading -> ${appHome}`);
      } catch (error) {
        log("config", `legacy migration skipped: ${error.message}`);
      }
    }
  } catch (error) {
    log("config", `prepare app home failed: ${error.message}`);
  }
  return appHome;
}

// ---------------------------------------------------------------------------
// 后端解析与启动
// ---------------------------------------------------------------------------
function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("无法分配本地端口"));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveBackend() {
  const override = process.env.VIBE_TRADING_EXECUTABLE;
  if (override && fs.existsSync(override)) {
    return { executable: override, argsPrefix: ["serve"], cwd: path.dirname(override) };
  }

  if (app.isPackaged) {
    const dir = path.join(process.resourcesPath, "backend");
    if (process.platform === "win32") {
      const exe = path.join(dir, "python.exe");
      if (fs.existsSync(exe)) {
        return {
          executable: exe,
          argsPrefix: ["-c", "import api_server; raise SystemExit(api_server.serve_main())"],
          cwd: dir,
          gtkBin: path.join(dir, "gtk", "bin"),
        };
      }
    } else if (process.platform === "darwin") {
      const pyBin = path.join(dir, "python", "bin");
      for (const name of ["python3.12", "python3.13", "python3.11", "python3"]) {
        const exe = path.join(pyBin, name);
        if (fs.existsSync(exe)) {
          return {
            executable: exe,
            argsPrefix: ["-c", "import api_server; raise SystemExit(api_server.serve_main())"],
            cwd: path.join(dir, "python"),
          };
        }
      }
    }
    return undefined;
  }

  // 源码模式：优先仓库根 .venv 里的 CLI 入口
  const venvExe =
    process.platform === "win32"
      ? path.join(REPO_DIR, ".venv", "Scripts", "vibe-trading.exe")
      : path.join(REPO_DIR, ".venv", "bin", "vibe-trading");
  if (fs.existsSync(venvExe)) {
    return { executable: venvExe, argsPrefix: ["serve"], cwd: REPO_DIR };
  }
  return undefined;
}

async function startBackend(appHome) {
  const resolved = resolveBackend();
  if (!resolved) {
    throw new Error("找不到后端运行时（缺少 resources/backend，或源码模式缺少 .venv）");
  }
  const port = await findFreePort();
  const url = `http://127.0.0.1:${port}/`;
  const args = [...resolved.argsPrefix, "--host", "127.0.0.1", "--port", String(port)];
  const env = { ...process.env, PYTHONUTF8: "1", PYTHONUNBUFFERED: "1" };
  if (!env.VIBE_TRADING_HOME) env.VIBE_TRADING_HOME = appHome;
  if (resolved.gtkBin && fs.existsSync(resolved.gtkBin)) {
    env.PATH = `${resolved.gtkBin}${path.delimiter}${env.PATH ?? ""}`;
    env.WEASYPRINT_DLL_DIRECTORIES = resolved.gtkBin;
  }
  log("backend", `spawn ${resolved.executable} (cwd=${resolved.cwd}, port=${port}, home=${env.VIBE_TRADING_HOME})`);
  const child = spawn(resolved.executable, args, {
    cwd: resolved.cwd,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", serverLog);
  child.stderr?.on("data", serverLog);
  child.once("error", (error) => log("backend", `spawn error: ${error.message}`));
  child.once("exit", (code, signal) => log("backend", `exited code=${code} signal=${signal}`));
  return { child, url, port, executable: resolved.executable, appHome: env.VIBE_TRADING_HOME };
}

async function waitForHealth(target, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const probe = `${target.url.replace(/\/$/, "")}${API_PROBE_PATH}`;
  while (Date.now() < deadline) {
    if (target.child.exitCode !== null) {
      throw new Error(`本地服务提前退出（code=${target.child.exitCode}）`);
    }
    try {
      const res = await fetch(probe, { signal: AbortSignal.timeout(2500) });
      if (res.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await delay(400);
  }
  throw new Error("等待本地服务就绪超时");
}

function stopBackend() {
  const target = backend;
  backend = null;
  const child = target?.child;
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  } catch (error) {
    log("backend", `stop error: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
function isHttpUrl(raw) {
  return /^https?:\/\//i.test(raw || "");
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: "#0b1322",
    title: APP_NAME,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  wc.on("will-navigate", (event, url) => {
    const allowedLocal = backend && url.startsWith(backend.url);
    const allowedFile = url.startsWith("file://");
    if (allowedLocal || allowedFile) return;
    event.preventDefault();
    if (isHttpUrl(url)) shell.openExternal(url).catch(() => {});
  });

  win.loadFile(LOADING_HTML).catch((error) => log("window", `loading page failed: ${error.message}`));
  mainWindow = win;
  return win;
}

// ---------------------------------------------------------------------------
// 自动更新（仅 Windows 打包版；GitHub Releases 同仓发布）
// ---------------------------------------------------------------------------
async function startAutoUpdater() {
  if (!app.isPackaged || process.platform !== "win32" || updaterStarted) return;
  updaterStarted = true;
  try {
    const mod = await import("electron-updater");
    const autoUpdater = mod.autoUpdater ?? mod.default?.autoUpdater;
    if (!autoUpdater) return;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    const check = () =>
      autoUpdater.checkForUpdatesAndNotify().catch((error) => log("update", `check failed: ${error.message}`));
    setTimeout(check, 15000);
    setInterval(check, 6 * 60 * 60 * 1000);
  } catch (error) {
    log("update", `updater unavailable: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// 启动流程
// ---------------------------------------------------------------------------
async function bootstrap() {
  log("app", `starting ${APP_NAME} desktop v${app.getVersion()} packaged=${app.isPackaged} platform=${process.platform}`);
  ensureModelEnv();
  const appHome = prepareAppHome();
  const win = createWindow();
  try {
    backend = await startBackend(appHome);
    await waitForHealth(backend, START_TIMEOUT_MS);
    log("backend", `healthy at ${backend.url}`);
    await win.loadURL(backend.url);
    log("app", `ui loaded (${Date.now() - startedAt} ms)`);
    if (SMOKE) {
      let title = "";
      try {
        title = win.webContents.getTitle();
      } catch {
        /* ignore */
      }
      writeSmoke({
        ok: true,
        url: backend.url,
        title,
        backendPid: backend.child.pid,
        backendExecutable: backend.executable,
        appHome: backend.appHome,
        elapsedMs: Date.now() - startedAt,
      });
      setTimeout(() => app.quit(), 600);
      return;
    }
    startAutoUpdater();
  } catch (error) {
    const detail = `${error.stack || error.message}\n--- recent backend output ---\n${recentOutput.slice(-15).join("\n")}`;
    log("app", `startup failed: ${detail}`);
    writeSmoke({ ok: false, error: String(error.message || error), elapsedMs: Date.now() - startedAt });
    if (!SMOKE) {
      dialog.showErrorBox("zyincome 启动失败", `本地服务启动失败：\n${error.message}\n\n日志目录：${logDir()}`);
    }
    quitting = true;
    app.quit();
  }
}

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.on("before-quit", () => {
  quitting = true;
  stopBackend();
});

app.on("window-all-closed", () => {
  app.quit();
});

app.whenReady().then(bootstrap);
