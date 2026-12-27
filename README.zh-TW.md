<p align="center"><img src="app-win/src/codeSkydive.Win/Assets/codeSkydive.png" width="128" height="128" alt="codeSkydive 圖示"></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <b>繁體中文</b></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="授權條款：MIT"></a>
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933" alt="Node.js 20+">
  <img src="https://img.shields.io/badge/MCP-HTTP%20%26%20stdio-111827" alt="MCP：HTTP 與 stdio">
  <img src="https://img.shields.io/badge/Windows-11-0078D6" alt="Windows 11">
  <img src="https://img.shields.io/badge/macOS-14%2B-000000" alt="macOS 14+">
</p>

# codeSkydive

**適用於任何 MCP Agent 的本機電腦操作執行層。**

codeSkydive 接收一項意圖，在本機執行完整的介面計畫，並回傳可驗證的結果。Agent 用一次 MCP 呼叫送出整段計畫，不必每次點擊都回到模型迴圈。

<p align="center"><img src="submission/assets/architecture.png" width="820" alt="codeSkydive 架構：Agent 透過 MCP 連線到 Node.js 服務；服務驅動平台 helper、WinUI 回饋層與桌面、應用程式或工作列目標"></p>

## 核心能力

- **意圖級 MCP。** 核心協定只有 `observe` 與 `act` 兩個工具。一次 `act` 可包含點擊、輸入、按鍵、捲動、拖曳與條件等待。
- **可驗證執行。** 每一步回傳效果，而不只是 `ok`：`confirmed`、`partial`、`unverifiable`、`suspected_noop` 或 `refused`。
- **背景優先。** 輸入預設走背景路徑，只有目標確實需要時才要求前景輸入。高風險目標、高完整性視窗與使用者正在操作的桌面會得到明確拒絕或延後。
- **Windows 原生執行。** Rust helper 透過具名管道使用 codeSkydive 協定，涵蓋 UIA、MSAA、Win32 訊息、截圖、目標解析與輸入路由。
- **統一視覺回饋。** 桌面、應用程式與工作列共用同一套 CUA 覆蓋層，顯示指標、按壓回饋、目標邊框與提示。回饋不是動作的前置條件。
- **本機優先的定位。** 元素、文字與本機視覺路徑優先於遠端模型；密碼欄位與憑證介面會在雲端請求前 fail-closed。

## 目前的 Windows 版本

Windows 產品是共享服務之上的 WinUI 3 外殼：啟動頁、指令列、結果卡、設定、系統匣、語音輸入與 CUA 覆蓋層。

<p align="center"><img src="submission/assets/launch-current.png" width="360" alt="codeSkydive Windows 啟動頁"><br><sub>目前的 Windows 啟動頁。</sub></p>

<p align="center"><img src="submission/assets/settings-model-current.png" width="620" alt="codeSkydive Windows 模型設定"><br><sub>目前 Windows 應用程式的模型設定介面。</sub></p>

目前版本包含面向真實桌面的可靠性路徑：健康檢查由 helper 管道讀取執行緒直接回覆，UIA 與控制操作使用獨立工作池；目前景輸入呼叫或請求長時間無法完成時，看門狗會重新啟動 helper。因此目標視窗無回應時，不會讓語音預檢與後續輸入無限排隊。

## 驗證結果

| 檢查項目 | 指令 | 目前結果 |
|---|---|---|
| Node.js 測試 | `npm test` | 1343 項：1336 通過，7 略過，0 失敗 |
| TypeScript | `npm run typecheck` | 通過 |
| Rust helper | `cargo test --manifest-path native-win/Cargo.toml` | 105 通過，0 失敗 |
| WinUI Release | `.\app-win\build.ps1` | 0 錯誤，42 個分析器警告 |
| Helper 自我檢查 | `node bin/codeskydive.js doctor` | helper、互動工作階段、UIA 與視窗擷取探測通過 |

helper 管道開啟後，直連健康檢查為 0.2–0.4 ms。合成的凍結視窗測試中，目前景輸入呼叫被掛起，看門狗在 10 秒後重新啟動 helper。Windows 長任務基準尚未完成，因此這裡不報告 Windows 任務成功率。

## 快速開始

環境需求：Node.js 20 或更新版本、Rust stable MSVC 工具鏈、.NET SDK 10 與 Windows SDK。macOS 應用程式位於 `app/`，在 macOS 上以 Xcode 建置。

```powershell
git clone https://github.com/xhe303708-tech/codeSkydive.git
cd codeSkydive
npm ci
cargo build --release --manifest-path native-win/Cargo.toml
.\app-win\build.ps1
.\app-win\build\codeSkydive.exe
```

服務透過 Streamable HTTP 在 `http://127.0.0.1:18790/mcp` 提供 MCP，也可用 `node bin/codeskydive.js mcp` 使用 stdio。檢查執行中的安裝：

```powershell
Invoke-RestMethod http://127.0.0.1:18790/health
node bin/codeskydive.js doctor
```

## 儲存庫目錄

| 路徑 | 內容 |
|---|---|
| `src/` | 共享 Node.js 服務：MCP 協定、計畫、排程、等待、驗證、語音、模型供應商與本機定位 |
| `native-win/` | Windows Rust helper：UIA/MSAA/Win32 執行、擷取、輸入安全與工作池 |
| `app-win/` | WinUI 3 Windows 應用程式及安裝指令碼 |
| `native/`、`app/` | macOS helper 與應用程式 |
| `test/` | 單元、整合與 Windows 桌面測試套件 |
| `docs/` | 執行器協定、平台說明與研究記錄 |
| `submission/` | 技術文件、重現指南、AI 協作報告與 Prompt 證據 |

## 文件

- [技術文件](submission/02-technical-document.md)
- [10 分鐘重現指南](submission/04-10-minute-reproduction.md)
- [Windows 執行器協定](docs/windows-executor.md)
- [原生執行器協定](docs/native-executor.md)
- [AI 協作與 Prompt 證據](submission/03-ai-collaboration-report.md)

## 授權條款

MIT。第三方元件與署名見 [NOTICE.md](NOTICE.md)。
