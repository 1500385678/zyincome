# zyincome Desktop 发版手册

本手册面向后续接手项目的任何 Agent 或开发者，涵盖 **Windows (x64 NSIS)**、**macOS (Apple Silicon `arm64` + Intel `x64`)** 的完整打包与 GitHub Releases 发布流程。

---

## 1. 整体更新链路总览

```text
源码仓 (Public: 1500385678/zyincome)
   │  推送 tag: vX.Y.Z
   ▼
GitHub Actions (.github/workflows/release-desktop.yml)
   ├─ prepare         → 在同仓创建 Draft Release (vX.Y.Z)
   ├─ build-windows   → windows-latest：前端构建 + CPython 3.12.10 嵌入运行时
   │                    + NSIS 安装包 + latest.yml，直传 Draft Release
   ├─ build-macos     → macos-15 (arm64) & macos-15-intel (x64)：
   │                    uv 可迁移 CPython 3.12 运行时 + DMG/ZIP + ad-hoc 签名
   │                    + 打包态后端冒烟，直传 Draft Release
   ├─ mac-manifest    → 下载 4 个 macOS 包，生成合并 latest-mac.yml 并上传
   └─ publish-release → 转正式 Release (--draft=false --latest)
   ▼
同仓 GitHub Releases（客户端免密读取）
   ├─ Windows：latest.yml + zyincome-Setup-X.Y.Z.exe(.blockmap)
   └─ macOS： latest-mac.yml + zyincome-X.Y.Z-mac-{arm64,x64}.{dmg,zip}(.blockmap)
```

> **为什么不用 `actions/upload-artifact`？** 账号的 Actions Artifact 免费存储配额为 500 MB，双平台产物约 1 GB 会直接爆配额。工作流改为各 Runner 直接 `gh release upload` 到同仓 Draft Release（`GITHUB_TOKEN`，`permissions: contents: write`），**零 Artifact 配额消耗**。

---

## 2. 标准发版流程（每次出新版必走）

### 步骤 1：更新版本号并同步锁文件

1. 修改 `desktop/package.json` 中的 `"version"`（例如从 `"1.0.0"` 改为 `"1.0.1"`）。
2. 在 `desktop/` 目录同步 `package-lock.json`（保证 CI 中 `npm ci` 严格通过）：
   ```powershell
   Set-Location H:\zyincome\desktop
   npm install --package-lock-only --no-audit --no-fund
   ```

### 步骤 2：（可选）本地 Windows 打包与打包态冒烟

先构建前端与后端运行时，再打 NSIS 包（不发布）：

```powershell
Set-Location H:\zyincome\frontend
npm ci --no-audit --no-fund
npm run build

Set-Location H:\zyincome\desktop
npm ci --no-audit --no-fund
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\build-backend.ps1 -Clean
npx electron-builder --win nsis --x64 --publish never
```

打包态冒烟（独立临时数据目录，绝不污染本机运行中的 8899 服务或用户数据）：

```powershell
$smokeOut  = "$env:TEMP\zyincome-smoke-out"
$smokeData = "$env:TEMP\zyincome-smoke-data"
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $smokeOut, $smokeData
New-Item -ItemType Directory -Force -Path $smokeOut, $smokeData | Out-Null
$env:ZYINCOME_SMOKE = '1'
$env:ZYINCOME_SMOKE_OUT = $smokeOut
$env:ZYINCOME_START_TIMEOUT_MS = '150000'
# 注意：打包版后端在 resources\backend，用户数据目录是 %APPDATA%\zyincome；
# 如需隔离数据可临时设置 APPDATA 到 $smokeData。
Start-Process -FilePath 'H:\zyincome\desktop\dist\win-unpacked\zyincome.exe' -Wait
Get-Content "$smokeOut\smoke.json"
```

确认 `smoke.json` 里 `"ok": true`、`"title"` 以 `zyincome` 开头。

> 源码模式冒烟（不需要先打包）：在 `desktop/` 下设 `ZYINCOME_SMOKE=1`、`ZYINCOME_SMOKE_OUT=<dir>` 后运行 `node_modules\electron\dist\electron.exe .`（需要仓库根 `.venv` 存在）。

### 步骤 3：提交代码并推送版本标签（触发自动双平台发版）

```powershell
Set-Location H:\zyincome
git status --short
git add <改动文件>
git commit -m "chore(release): v1.0.1"
git tag -a v1.0.1 -m "zyincome Desktop v1.0.1"
git push origin main
git push origin v1.0.1
```

推送 `v*` 标签后会自动触发 `.github/workflows/release-desktop.yml`。也可在 Actions 页面手动点 **Run workflow** 并填入版本号。

### 步骤 4：监控 GitHub Actions 与 12 个发布资产

本机未装 `gh` CLI。可直接打开 `https://github.com/1500385678/zyincome/actions`，或用 Python + `git credential fill` 查询流水线状态（切勿打印 token）：

- 检查 `https://api.github.com/repos/1500385678/zyincome/actions/runs?per_page=3`
- 确认以下 Job 全部 `conclusion=success`：
  1. `Prepare Draft Release`
  2. `Build & Upload Windows (NSIS x64)`
  3. `Build & Upload macOS (arm64)` 与 `Build & Upload macOS (x64)`
  4. `Generate combined latest-mac.yml`
  5. `Publish Final Release`
- 确认 `https://github.com/1500385678/zyincome/releases/tag/vX.Y.Z` 包含全部 **12 个资产**：

| 平台 | 资产 |
| --- | --- |
| Windows (x64) | `zyincome-Setup-<ver>.exe`、`zyincome-Setup-<ver>.exe.blockmap`、`latest.yml` |
| macOS arm64 | `zyincome-<ver>-mac-arm64.dmg`、`.dmg.blockmap`、`.zip`、`.zip.blockmap` |
| macOS x64 | `zyincome-<ver>-mac-x64.dmg`、`.dmg.blockmap`、`.zip`、`.zip.blockmap` |
| macOS 清单 | `latest-mac.yml`（必须同时包含 arm64 与 x64 的 zip 和 dmg 条目） |

### 步骤 5：发版后验收（全部通过才算发版完成）

```powershell
Set-Location H:\zyincome
node desktop\scripts\verify-release.mjs 1.0.1
```

脚本会断言：Release 不是草稿、12 个资产齐全、`latest.yml` / `latest-mac.yml` 版本号正确、清单里的每个 `url` 都能 `HEAD 200`，最后输出 `RELEASE_E2E_VERIFIED: 1.0.1`。

---

## 3. 打包细节与排障

### 3.1 后端运行时布局

| 平台 | 运行时 | 构建脚本 | 前端 dist 落点 |
| --- | --- | --- | --- |
| Windows | `desktop/runtime/backend`（`python.exe` + `Lib/site-packages`） | `scripts/build-backend.ps1`（CPython 3.12.10 embeddable，`requirements-windows-lock.txt --require-hashes`） | `Lib/frontend/dist` |
| macOS | `desktop/runtime/backend/python`（`bin/python3.12` + `lib/python3.12/site-packages`） | `scripts/build-backend-mac.sh`（`uv python install 3.12`，依赖按 `agent/requirements.txt` 现场解析） | `lib/python3.12/frontend/dist` |

两个脚本都会额外安装 `desktop/requirements-runtime-extra.txt`（`langchain-anthropic`）——默认模型配置（MiniMax Anthropic 兼容端点 / `DeepSeek-Flash`）依赖它。

### 3.2 常见问题

- **macOS 首次打开提示「无法验证开发者 / 已损坏」**：ad-hoc 签名未公证。执行 `xattr -cr "/Applications/zyincome.app"` 或在「系统设置 → 隐私与安全性」点「仍要打开」。
- **macOS runner 标签**：arm64 用 `macos-15`，x64 用 `macos-15-intel`。`macos-latest` 会随 GitHub 迁移漂移，不要用。arm64 偶发排队 15 分钟被取消 → 在 Actions 页对失败 run 点 **Re-run failed jobs**。
- **`npm ci` 报 lock 不同步**：在 `desktop/` 或 `frontend/` 跑 `npm install --package-lock-only --no-audit --no-fund` 更新锁文件后提交。
- **Windows 打包失败且报 `Get-FileHash` 找不到**：用 `powershell.exe`（Windows PowerShell 5.1）而不是 pwsh 7 跑 `build-backend.ps1`。
- **升级 Python 依赖锁（Windows）**：
  ```bash
  uv pip compile --python-platform x86_64-pc-windows-msvc --python-version 3.12 --generate-hashes \
    --output-file desktop/requirements-windows-lock.txt agent/requirements.txt
  ```
  重新生成后需要再跑一次本地 Windows 打包冒烟。
- **自动更新**：仅 Windows 启用（electron-updater 读同仓 Releases 的 `latest.yml`）。macOS 未启用（ad-hoc 签名无法通过 Squirrel.Mac 校验）。
- **回滚**：把 Release 重新标成草稿/删除 tag，重打修订版本号即可；客户端不会回退到旧版本。
