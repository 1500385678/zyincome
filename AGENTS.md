# zyincome — Agent 协作与工程总纲

任何接手本仓库的 Agent 在修改代码、提交 Git 或发布桌面端新版本前，请先阅读本文件与 [RELEASE.md](./RELEASE.md)。

## 1. 项目基础信息与仓库分工

| 项目 | 值 |
| --- | --- |
| 本地目录 | `H:\zyincome` |
| 源码 + 发布仓库（Public） | `https://github.com/1500385678/zyincome`（主分支 `main`） |
| GitHub Releases（同仓） | `https://github.com/1500385678/zyincome/releases`（整包安装包 + `latest.yml` / `latest-mac.yml`） |
| 桌面端代码 | `desktop/`（Electron 40 + electron-builder 26，主进程 `desktop/src/main/index.js`） |
| 本地 Web 开发 | 后端 `vibe-trading serve --port 8899`；前端 `cd frontend && npm run dev`（5899） |
| 桌面端后端入口 | 打包态 `resources/backend`；源码态 `H:\zyincome\.venv\Scripts\vibe-trading.exe` |

> **说明**：zyincome 基于 HKUDS/Vibe-Trading（MIT，见 `LICENSE` / `NOTICE`）品牌化而来：图标、标题、侧边栏品牌已换成 zyincome。上游 Python 包名保留 `vibe-trading-ai`、CLI 仍叫 `vibe-trading`，是内部标识，不要改（桌面端源码模式靠 `pyproject.toml` 的 `name = "vibe-trading-ai"` 定位项目）。

## 2. 架构与核心约定（踩坑红线）

1. **桌面端启动链**：`desktop/src/main/index.js` → 找空闲回环端口 → 拉起 Python 后端（`python -c "import api_server; raise SystemExit(api_server.serve_main())" --host 127.0.0.1 --port <port>`）→ 轮询 `/api/setup/status` → `loadURL(http://127.0.0.1:<port>/)`。退出时 Windows 用 `taskkill /T /F` 杀进程树、macOS 用 SIGTERM。先显示 `desktop/src/renderer/loading.html` 启动画面。
2. **前端 dist 的落点**：`api_server.serve_main()` 以 `Path(api_server.__file__).parent.parent` 作为 `repo_root`，前端必须放在 `repo_root/frontend/dist`：
   - Windows 运行时：`desktop/runtime/backend/Lib/frontend/dist`（`api_server.py` 在 `Lib/site-packages`）
   - macOS 运行时：`desktop/runtime/backend/python/lib/python3.12/frontend/dist`（`api_server.py` 在 `lib/python3.12/site-packages`）
   两个构建脚本已自动复制；改运行时布局时必须同步这里。
3. **运行时依赖必须含 anthropic 适配**：zyincome 的模型配置走 MiniMax 的 Anthropic 兼容端点（`https://api.minimaxi.com/anthropic`，模型 `DeepSeek-Flash`），需要 `langchain-anthropic`。基础锁文件 / `agent/requirements.txt` 里**没有**它，由 `desktop/requirements-runtime-extra.txt` 单独补装 —— 别删这个文件或对应安装步骤，否则打包版会在调用模型时报缺少适配器。
4. **Windows 运行时**：`desktop/scripts/build-backend.ps1`（CPython 3.12.10 embeddable，校验 SHA256；`desktop/requirements-windows-lock.txt` `--require-hashes`；再 `--no-deps` 装项目；再装 extra；GTK 精简 DLL 供 WeasyPrint）。必须用 Windows PowerShell（`powershell.exe`）执行，不要用 pwsh 7。
5. **macOS 运行时**：`desktop/scripts/build-backend-mac.sh`（`uv python install 3.12` 的可迁移 CPython；`uv pip install --system --python ...`；`--no-deps` 装项目）。mac 依赖按 `agent/requirements.txt` 现场解析，没有 mac 锁文件。
6. **macOS 签名**：没有 Apple 付费证书。`desktop/scripts/after-pack.mjs` 给 `backend/python/bin/*` 加执行位并 `codesign --force --deep --sign -`（ad-hoc），否则 Apple Silicon 报「已损坏」。用户首次打开提示无法验证开发者时执行 `xattr -cr "/Applications/zyincome.app"`。
7. **自动更新**：仅 Windows 打包版启用（electron-updater，`publish` 指向 `1500385678/zyincome`，读同仓 Releases 的 `latest.yml`；启动 15s 后 + 每 6h 检查）。macOS 暂不启用自动更新（ad-hoc 签名过不了 Squirrel.Mac 校验）。
8. **凭据与工具环境**：本机 Windows **未安装 `gh` CLI**；调用 GitHub API 用 Python `urllib.request` + `git credential fill`（**严禁打印或提交任何 Token**）。Actions 内上传资产用内置 `GITHUB_TOKEN`（`permissions: contents: write`，同仓），不需要额外 PAT Secret。
9. **runner 标签**：macOS arm64 用 `macos-26`，macOS x64 用 `macos-15-intel`；不要用 `macos-latest` 做发版（它已迁到 macOS 26 arm64，会漂移）。

## 3. 日常开发与发版速查

- **源码模式跑桌面端**（需要 `H:\zyincome\.venv` 存在；也可用 `VIBE_TRADING_EXECUTABLE` 指向任意 `vibe-trading.exe`）：
  ```powershell
  cd H:\zyincome\desktop
  npm install
  npm start
  ```
- **前端构建**：`cd H:\zyincome\frontend; npm ci; npm run build`
- **桌面端烟雾测试（源码模式）**：`ZYINCOME_SMOKE=1` + `ZYINCOME_SMOKE_OUT=<dir>` 启动 `electron .`，加载完成后写 `smoke.json`（`ok:true`）。
- **发布桌面端新版本（Windows + macOS）**：详见 **[RELEASE.md](./RELEASE.md)**。
