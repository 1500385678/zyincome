<p align="center">
  <img src="assets/icon.png" width="128" alt="zyincome logo" />
</p>

<h1 align="center">zyincome</h1>

<p align="center"><b>你的 AI 财富研究智能体团队</b></p>

<p align="center">自然语言金融研究 · 多智能体协作 · 回测 · 文档阅读 · 跨市场分析</p>

---

## 下载

到 [Releases](https://github.com/1500385678/zyincome/releases) 下载最新桌面端：

| 平台 | 安装包 |
| --- | --- |
| Windows (x64) | `zyincome-Setup-<版本>.exe`（一键安装，内置自动更新） |
| macOS Apple Silicon | `zyincome-<版本>-mac-arm64.dmg` |
| macOS Intel | `zyincome-<版本>-mac-x64.dmg` |

> **macOS 首次打开提示**：安装包为免费 ad-hoc 签名（未公证）。若提示无法验证开发者，请在终端执行一次 `xattr -cr "/Applications/zyincome.app"`，或在「系统设置 → 隐私与安全性」中点「仍要打开」。

桌面端内置完整的 Python 后端运行时与前端界面，安装后直接打开即可；首次使用请在应用内「设置 → 模型」配置模型服务商与 API Key（也支持写入 `~/.vibe-trading/.env`）。

## 本地开发

```powershell
# 1) 后端（Python 3.11–3.14）
uv venv .venv
uv pip install -e . "langchain-anthropic>=1.3.0,<2"

# 2) 前端
cd frontend; npm ci; npm run build; cd ..

# 3) 启动 Web / API（生产模式：后端同端口托管 frontend/dist）
.\.venv\Scripts\vibe-trading.exe serve --port 8899    # http://127.0.0.1:8899

# 4) 或启动 Electron 桌面端（源码模式，自动使用仓库根 .venv 后端）
cd desktop; npm install; npm start
```

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `agent/` | Python 后端：API 服务、Agent、回测、数据源、研究工具 |
| `frontend/` | React + Vite 前端界面 |
| `desktop/` | Electron 桌面壳（`src/main/index.js`）、打包脚本、图标 |
| `guides/` `wiki/` | 使用文档与站点资料 |
| `AGENTS.md` | Agent 协作与工程总纲（改代码/发版前必读） |
| `RELEASE.md` | 桌面端双平台发版手册（Windows + macOS） |

## 发版

推送 `v*` 标签触发 [`.github/workflows/release-desktop.yml`](.github/workflows/release-desktop.yml)，自动构建 Windows NSIS + macOS（arm64 / x64）DMG/ZIP 并发布到 GitHub Releases。完整流程见 [RELEASE.md](RELEASE.md)。

## 致谢与许可

zyincome 基于开源的 [Vibe-Trading](https://github.com/HKUDS/Vibe-Trading)（MIT License，版权归 HKUDS 及贡献者所有）品牌化而来，遵循原许可保留 `LICENSE` 与 `NOTICE`。上游完整说明见 [`UPSTREAM_README.md`](UPSTREAM_README.md)，细分文档见 `guides/` 与 `wiki/`。
