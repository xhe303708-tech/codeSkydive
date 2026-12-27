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

**說一句，codeSkydive 就替你做。**

**把自然語言，變成電腦上的真實動作，並帶回可驗證的結果。**

打開語音或指令列，直接說你想做什麼：「點那個按鈕」「輸入 12+30」「在 2048 裡向左」。AI Agent 理解你的意圖並規劃步驟，codeSkydive 在你的真實電腦上完成操作、讀回變化、告訴你結果。**不用寫自動化指令碼，不用雙手操作滑鼠鍵盤，說一句就行。**

codeSkydive 不是模型，也不是另一個聊天應用程式。它是給任何 AI Agent 一雙真實電腦之手的本機執行層，同時把控制權留在使用者手裡。

<p align="center"><img src="submission/assets/architecture.png" width="820" alt="codeSkydive 架構：Agent 透過 MCP 連線到 Node.js 服務；服務驅動平台 helper、WinUI 回饋層與桌面、應用程式或工作列目標"></p>

## 說一句，它就去做

1. **你說。** 打開指令列，用自己的話說明想要的結果；也可以直接打字。
2. **Agent 理解。** AI Agent 把這句話拆成計畫：操作哪個應用程式、目標是哪一個、按什麼步驟執行。
3. **codeSkydive 動手。** 它在真實桌面、應用程式或瀏覽器裡點擊、輸入、捲動、拖曳、等待。
4. **結果有據。** 它讀回結果，回傳 `confirmed`、`partial`、`unverifiable`、`suspected_noop` 或 `refused`，而不只是「已點擊」。

## 看它如何運作

下面兩段動畫都是為本儲存庫新錄製的目前 Windows 版本真實執行畫面。

<p align="center"><img src="docs/images/codeskydive-calculator.gif" width="340" alt="codeSkydive 驅動 Windows 計算機：按 Esc，再輸入 12+30=，螢幕顯示 42"><br><sub><b>計算機 · Windows 原生 helper。</b>codeSkydive 清空顯示並輸入 <code>12+30=</code>，目前版本讀回 <code>42</code>。真實螢幕錄製。</sub></p>

<p align="center"><img src="docs/images/codeskydive-2048.gif" width="440" alt="codeSkydive 透過瀏覽器 CDP 通道在 Microsoft Edge 中玩 2048；12 次方向鍵讓分數從 20 變成 80，並合成 16"><br><sub><b>2048 · 瀏覽器 CDP 路徑。</b>透過 codeSkydive 的瀏覽器 CDP 通道送出 12 次方向鍵：分數 20 → 80，並合成出 16。真實瀏覽器錄製。</sub></p>

## 你可以用它做什麼

- **透過任何 MCP Agent 操作任何應用程式。** 連接 Claude Code、OpenCode、DeepSeek Harness 或任何 MCP 用戶端，用一句話說明目標；Agent 不需要為每個按鈕重新發明一個工具。
- **一句話變成整段計畫。** 開啟應用程式、點擊元素、輸入文字、按鍵、捲動、拖曳、視覺定位、條件等待與結果驗證，都可以放進一次 `act` 呼叫。
- **操作真實桌面。** 桌面圖示、應用程式視窗與 Windows 工作列都是正式目標。原生 helper 以 UIA、MSAA 與 Win32 執行輸入，並回傳介面發生了什麼變化。
- **瀏覽器也能自動化。** Chromium 頁面可以走快速 CDP 路徑；不適用的頁面回退到真實鍵盤與滑鼠。上面的 2048 動畫就是這條路徑。
- **處理日常任務。** 計算機與記事本、表單與設定視窗、批次點擊、試算表儲存格、檔案對話框、2048 這類瀏覽器遊戲，以及各種重複的桌面操作。
- **模型由你選擇。** 可以使用本機模型、OpenAI 相容端點、託管轉送服務或 OpenCode CLI；API Key 只保存在本機設定。
- **把控制權留在使用者手上。** 預設優先使用背景輸入，需要前景時必須有明確理由。密碼欄位與憑證介面會在送出雲端請求前 fail-closed；高風險應用程式、高完整性視窗以及使用者正在操作時會明確拒絕或延後。
- **讓操作過程看得見。** 內建的文字/語音指令列、結果卡與 CUA 游標覆蓋層會顯示目標、動作與結果；視覺回饋不會阻塞真實輸入。

## 用 OpenCode CLI 免費開始

codeSkydive 已對接 **OpenCode CLI**，把它作為內建 Agent 的執行入口。安裝 OpenCode CLI 後，在 **設定 → 模型** 中選擇它，就可以在指令列裡直接使用它的 **免費模型** 開始體驗——不需要另外準備 API Key。免費模型的可用範圍與額度以 OpenCode 目前提供為準。之後想換模型，可隨時切換到本機執行環境或自己的 API 供應商，介面與任務流程保持不變。

## 與其他方案的差異

| | **codeSkydive** | ChatGPT / Operator 這類模型內 computer use | 單步 MCP 電腦操作封裝 |
|---|---|---|---|
| 產品形態 | 任何 MCP Agent 可呼叫的本機執行層 | 由模型驅動的 Agent 產品體驗 | 一次曝露一個動作的 MCP 工具 |
| 任務單位 | 一次 `act` 包含多個步驟 | 模型迴圈：截圖 → 思考 → 動作，每次一個動作 | 每個動作一次工具呼叫 |
| 等待 | 本機條件與逾時控制 | 由模型決定下一輪 | 通常交給呼叫端或模型 |
| 結果 | 五種狀態、逐步證據與提示 | 模型自行解讀截圖 | 通常是簡單的成功/失敗 |
| 本機驗證 | 讀回、快照、條件與時間 | 主要依賴模型自述 | 通常留給呼叫端 |
| Windows 執行 | 以 UIA、MSAA、Win32 為基礎的 Rust helper | 供應商自己的實作 | 取決於封裝 |
| 模型選擇 | 本機、OpenAI 相容、託管轉送或 OpenCode CLI | 綁定供應商 | 取決於封裝 |
| 免費開始 | OpenCode CLI 免費模型 | 供應商應用程式或帳號 | 取決於封裝 |
| 用戶端 | 任何 MCP 用戶端 | 綁定供應商的應用程式/API | 任何 MCP 用戶端 |

這張表是架構層面的比較，不是經過控制的耗時或成本實測。codeSkydive 不聲稱取代模型；它給模型一套更安全、可驗證的電腦操作能力。下面的數字只來自本儲存庫目前 codeSkydive 版本的實測。

## 目前的 Windows 版本

Windows 產品是共享 Node.js 服務之上的 WinUI 3 外殼：啟動頁、指令列、結果卡、設定、系統匣、語音輸入與 CUA 覆蓋層。

<p align="center"><img src="submission/assets/launch-current.png" width="360" alt="codeSkydive Windows 啟動頁"><br><sub>目前的 Windows 啟動頁。</sub></p>

<p align="center"><img src="submission/assets/settings-model-current.png" width="620" alt="codeSkydive Windows 模型設定"><br><sub>目前 Windows 應用程式的模型設定介面。</sub></p>

helper 針對真實桌面做了可靠性處理：健康檢查由管道讀取執行緒直接回覆，UIA 與控制操作使用獨立工作池；目前景輸入呼叫或請求長時間無法完成時，看門狗會重新啟動 helper。無回應的目標視窗無法再讓語音預檢與後續輸入無限排隊。

## CUA 與實機測試

| 檢查或展示 | 證明了什麼 | 結果 |
|---|---|---|
| 計算機，原生 helper | 在真實 Windows 應用程式上完成點擊/鍵盤投遞與讀回 | `12+30=` → **42**；上方動畫 |
| Edge 中的 2048，瀏覽器 CDP 路徑 | 透過 codeSkydive 的 CDP 通道送出瀏覽器鍵盤輸入 | 12 次移動；分數 **20 → 80**；合成 **16** 方塊；上方動畫 |
| CUA 回饋測試套件 | 目標綁定、游標覆蓋層與工作列目標 | `test/cua-animator-ui.test.js`、`test/cua-objects*.test.js`、`test/win-taskbar.test.js` 在完整套件中通過 |
| 凍結視窗看門狗 | 卡住的前景輸入呼叫不會拖垮 helper | 合成測試：前景輸入鎖卡住 **10 s** 後 helper 自動重新啟動 |
| Node.js 套件 | 服務、Agent、執行器、語音、平台與回歸 | **1343 項 — 1336 通過，7 略過，0 失敗** |
| TypeScript | 服務型別 | **通過** |
| Rust helper | Windows 原生執行 | **105 通過，0 失敗** |
| WinUI Release | Windows 產品建置 | **0 錯誤，42 個分析器警告** |
| Helper 自我檢查 | 桌面工作階段、UI Automation 與視窗擷取 | helper、互動工作階段、UIA 與擷取探測通過 |

helper 管道開啟後，直連健康檢查為 **0.2–0.4 ms**。Windows 長任務基準尚未完成，因此這裡不報告 Windows 任務成功率。完整的機器可讀資料與文件證據位於 `submission/` 與 `test/`。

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
