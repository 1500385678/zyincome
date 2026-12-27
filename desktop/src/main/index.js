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
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, "..", ".."); // desktop/（开发）或 app.asar（打包）
const REPO_DIR = path.resolve(APP_DIR, ".."); // 仓库根目录（仅源码模式用于找 .venv）
const LOADING_HTML = path.join(__dirname, "..", "renderer", "loading.html");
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

async function startBackend() {
  const resolved = resolveBackend();
  if (!resolved) {
    throw new Error("找不到后端运行时（缺少 resources/backend，或源码模式缺少 .venv）");
  }
  const port = await findFreePort();
  const url = `http://127.0.0.1:${port}/`;
  const args = [...resolved.argsPrefix, "--host", "127.0.0.1", "--port", String(port)];
  const env = { ...process.env, PYTHONUTF8: "1", PYTHONUNBUFFERED: "1" };
  if (resolved.gtkBin && fs.existsSync(resolved.gtkBin)) {
    env.PATH = `${resolved.gtkBin}${path.delimiter}${env.PATH ?? ""}`;
    env.WEASYPRINT_DLL_DIRECTORIES = resolved.gtkBin;
  }
  log("backend", `spawn ${resolved.executable} (cwd=${resolved.cwd}, port=${port})`);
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
  return { child, url, port, executable: resolved.executable };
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
  const win = createWindow();
  try {
    backend = await startBackend();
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
