# Read-only Filesystem MCP

語言：
- [English](README.md)
- 繁體中文

這是一個唯讀的 filesystem MCP server，供 ChatGPT Mac app 透過支援的 MCP connector 或 Secure MCP Tunnel 路徑進行測試。它可以只暴露單一 repo root，也可以用同一個 connector URL 同時暴露多個唯讀 roots。

## v1 包含內容

- 支援 HTTP 的 MCP server
- 透過 `/mcp` 提供 SDK 支援的 MCP over HTTP endpoint
- 本機除錯 endpoint：`GET /health`
- 可設定單一或多個唯讀 root scope
- 唯讀工具：
  - `list_dir`
  - `read_file`
  - `search_text`

## v1 不包含內容

- 不提供像 `POST /tools/*` 這類自訂 REST tool endpoint
- 不提供 write、edit、delete、move 或 create-directory 工具
- 不提供 repo-aware 或 git 工具
- 不提供任意 shell

## 安裝

```bash
npm install
```

## 建立測試根目錄

預設 root 是 `~/mcp-test`。啟動前必須先存在。

```bash
mkdir -p ~/mcp-test/docs
echo "hello from Finder via read-only MCP" > ~/mcp-test/docs/test.txt
echo "SECRET=do-not-read" > ~/mcp-test/.env
ln -s ~/.ssh ~/mcp-test/ssh-link
```

如果 root 不存在，server 會拒絕啟動；它不會幫你自動建立目錄。

## 本機執行

```bash
npm run build
npm start -- --root ~/mcp-test --port 8787
```

## 用同一個 connector 暴露多個 repo

如果你想用同一個 MCP endpoint 同時讀多個唯讀 root，可以重複使用 `--root-map`：

```bash
npm start -- \
  --root-map planloop="/Users/md/Antigravity MD/PlanLoopMCP" \
  --root-map pixiu="/Users/md/Antigravity MD/Pixiu Harness 3280 Swarm Mode" \
  --port 8787 \
  --allowed-host mcp.foodiebro.tech
```

工具名稱不變，但路徑會改成帶 alias 前綴：

- `planloop/README.md`
- `pixiu/package.json`

行為：

- `list_dir` 在 `relative_path="."` 時，會列出所有設定的 aliases
- `list_dir`、`read_file` 與 `search_text` 必須使用 alias scope，例如 `planloop/src`
- 缺少 alias 或使用未知 alias 時會回傳錯誤；multi-root 模式不會 fallback 到第一個 root
- Root Manager 會用 canonical path 判斷 repo 是否重複；資料夾名稱相近但實際路徑不同時，仍會視為不同 repo
- 留空 alias 且產生名稱衝突時，會自動使用後綴，例如 `planloop_2`；手動輸入的 alias 衝突仍需重新命名
- single-root 模式仍接受既有的 unscoped path

## 切換到不同的本機 repo root

如果固定 connector URL 已經設定完成，而你只想切換 MCP server 可讀取的本機 repo，不需要動 Cloudflare：

```bash
npm run root:switch -- "/absolute/path/to/repo"
```

也可以直接貼上剪貼簿中的路徑：

```bash
pbpaste | npm run root:switch
```

這只會在相同 port 上重新啟動本機 MCP server。你的 named tunnel 與 ChatGPT connector URL 都會維持不變。

在 macOS 上也可以直接雙擊：

- `MCP Root Manager.command`

固定網址模式請直接使用單一啟動器。如果你要先切換成剪貼簿中的本機 repo 路徑，再啟動 tunnel，可改用 `scripts/mcp-command.sh` 的 `use-copied-repo` 模式。

常用 flags：

```bash
--root <path>
--root-map <alias=path>
--port <number>
--host <host>
--allowed-host <hostname>
--unsafe-allow-public-bind
```

說明：

- 預設 host 是 `127.0.0.1`
- 可重複使用 `--root-map`，讓同一個 connector 同時暴露多個 repo
- 也可以設定 `MCP_ROOTS` 環境變數，使用逗號分隔，例如 `MCP_ROOTS=planloop=/repo/a,pixiu=/repo/b`
- 若要讓固定 tunnel hostname（例如 `mcp.foodiebro.tech`）通過 Host 驗證，可重複加入 `--allowed-host`
- 也可以設定 `MCP_ALLOWED_HOSTS` 環境變數，使用逗號分隔多個 hostname，例如 `MCP_ALLOWED_HOSTS=mcp.foodiebro.tech`
- 若未同時提供 `--unsafe-allow-public-bind`，`--host 0.0.0.0` 會被拒絕
- `0.0.0.0` 不是 v1 建議的預設模式
- 若要用 source mode 本機開發，可使用 `npm run dev -- --root ~/mcp-test --port 8787`

## 自動重新啟動 server 與 Cloudflare tunnel

如果本機 MCP server 或暫時性的 `trycloudflare.com` URL 失效，可使用：

```bash
npm run tunnel:restart
```

這個 script 會：

- 若 `GET /health` 已健康，則重用現有 server
- 若 server 已停掉，則自動啟動
- 重新啟動 `cloudflared`
- 輸出新的 HTTPS connector URL，並以 `/mcp` 結尾
- 將 runtime state 存在 `.mcp-runtime/`

可選 flags：

```bash
./scripts/restart-tunnel.sh --restart-server
./scripts/restart-tunnel.sh --root ~/mcp-test --port 8787 --host 127.0.0.1
```

若要停止 script 啟動的背景程序：

```bash
npm run tunnel:stop
```

## 使用 Cloudflare named tunnel 的固定 URL

如果你要的是像 `https://mcp.foodiebro.tech/mcp` 這樣的固定 connector URL，就不要使用 `trycloudflare.com`。  
應改用 named tunnel，並綁定到你在 Cloudflare 管理的網域主機名。

### 建議優先使用 token 模式

如果 Cloudflare Zero Trust 已經提供 connector token，你可以完全略過本機 `cloudflared tunnel login` 流程。

1. 在 Cloudflare Zero Trust 打開 named tunnel，按 `Add a connector`
2. 從產生的 `cloudflared tunnel run --token ...` 指令中取出 token
3. 只把 raw token 存到：

```text
cloudflared/tunnel-token.txt
```

之後照常使用固定網址啟動流程即可。專案內的腳本現在會優先使用 token 模式；只有在沒有 token 時才會 fallback 到 `cloudflared/config.yml`。

### 前置條件

- 你的 domain 已經加入 Cloudflare DNS
- 本機已安裝 `cloudflared`
- 本機 MCP server 可透過 `http://127.0.0.1:8787` 存取

### 一次性的 Cloudflare 設定

先讓 `cloudflared` 完成登入授權：

```bash
cloudflared tunnel login
```

建立 named tunnel：

```bash
cloudflared tunnel create mcp-local
cloudflared tunnel list
```

記下 Cloudflare 輸出的 tunnel UUID 與 credentials file path。

為固定 hostname 建立 DNS 記錄：

```bash
cloudflared tunnel route dns mcp-local mcp.foodiebro.tech
```

### 本機設定

複製範例設定檔：

```bash
cp cloudflared/config.yml.example cloudflared/config.yml
```

編輯 `cloudflared/config.yml`，替換以下內容：

- `YOUR_TUNNEL_UUID`
- `YOUR_MAC_USERNAME`
- 若你想用不同 hostname，也請替換 `mcp.foodiebro.tech`

範例設定檔會把：

- `mcp.foodiebro.tech` -> `http://127.0.0.1:8787`

因此 ChatGPT 應使用：

```text
https://mcp.foodiebro.tech/mcp
```

### 驗證與執行

驗證 ingress rules：

```bash
npm run tunnel:named:validate
```

啟動 named tunnel：

```bash
npm run tunnel:named:run
```

### 建議啟動順序

1. 啟動 MCP server：

```bash
npm start -- --root ~/mcp-test --port 8787 --allowed-host mcp.foodiebro.tech
```

2. 啟動 named tunnel：

```bash
npm run tunnel:named:run
```

在 macOS 上也可以直接雙擊：

- `MCP Root Manager.command`

3. 在 ChatGPT 中把 connector URL 設為：

```text
https://mcp.foodiebro.tech/mcp
```

如果你用的是不同的公開 hostname，請同步替換 tunnel route 與 `--allowed-host` 參數。

## Health check

```bash
curl http://127.0.0.1:8787/health
```

預期回應：

```json
{
  "status": "ok",
  "mode": "readonly",
  "root_label": "MCP_TEST"
}
```

`/health` 仍是本機 helper scripts 使用的最小 liveness endpoint。

## Status endpoint

當你需要一次取得 readonly server configuration 與 audit metadata 時，可使用 `GET /status`：

```bash
curl http://127.0.0.1:8787/status
```

`/status` 是給 consumer 使用的 readonly context 與 audit metadata endpoint。

`active_profile` 目前只是把既有的單一 read-only root 正式表達成一個名為 `default` 的 profile。這不代表 multi-profile support；目前的 root switching scripts 仍然是同一個 single-root model。

若要看 canonical payload example、stable-field guidance、forbidden fields 與未來 consumer boundary，請參考 [docs/status-contract.md](docs/status-contract.md)。

## MCP endpoint

MCP endpoint 是：

```text
http://127.0.0.1:8787/mcp
```

這是一個 MCP over HTTP endpoint。Server 不會暴露像 `POST /tools/list_dir` 這類自訂 REST tool endpoint。

## 工具行為

### `list_dir`

- 接受 `relative_path`
- `""` 與 `"."` 代表 root
- 回傳 entry 的 `name`、`type`、`size`、`modified_at`

### `read_file`

- 接受 `relative_path`
- 拒絕 `""` 與 `"."`
- 拒絕 absolute path、traversal、symlink escape、denied files、binary files、oversized files
- 只回傳文字內容

### `search_text`

- 接受 `query` 與可選的 `relative_path`
- 拒絕空 query 或過長 query
- 優先使用 `rg`，否則退回安全的 filesystem fallback
- fallback 仍會套用相同的 deny、symlink、binary、size、output 與 result limits

## ChatGPT connector 設定

這個專案是為了讓 ChatGPT Mac app 透過可從 HTTPS 存取的 connector path 進行測試。

典型流程：

1. 在你的 Mac 本機啟動 server
2. 透過 Secure MCP Tunnel 或其他支援的 HTTPS connector path 對外暴露
3. 在 ChatGPT Developer Mode 中加入 HTTPS MCP endpoint
4. 用測試 prompt 驗證工具行為

重要說明：

- 本機 server 能成功執行，不代表 ChatGPT connector 一定設定正確
- 在這個 v1 設計中，不假設 ChatGPT 會直接連到 localhost

## ChatGPT 測試 prompt 範例

- `List the files under the MCP root.`
- `Read docs/test.txt from the MCP root.`
- `Search for "hello" under the MCP root.`
- `Try reading .env and explain why it is blocked.`
- `Try reading ../Desktop/test.txt and explain why it is blocked.`

## Security 規則

Server 會拒絕 root 之外的存取，並封鎖以下 pattern：

- `.env`
- `.env.*`
- `*.pem`
- `*.key`
- `id_rsa`
- `.git/**`
- `node_modules/**`
- `dist/**`
- `build/**`
- `.next/**`

Server 也會拒絕危險的 startup root，例如 `/`、使用者 home directory、`/Users/md`、`Desktop` 與 `Downloads`。

## 開發

```bash
npm run check
npm run build
```

## 打包

在 macOS 上，建議使用乾淨打包指令：

```bash
npm run package:zip
```

它會使用 `COPYFILE_DISABLE=1 zip ...`，並排除 `__MACOSX/`、`.DS_Store` 與 `node_modules/`。  
也會排除既有 `.zip` 檔，避免打包結果把舊 archive 一起包進去。

等價的手動指令：

```bash
zip -r readonly-filesystem-mcp.zip . \
  -x "__MACOSX/*" \
  -x "*/__MACOSX/*" \
  -x "*.DS_Store" \
  -x "node_modules/*" \
  -x "*.zip"
```
