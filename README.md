# Read-only Filesystem MCP

Language:
- English
- [繁體中文](README.zh-TW.md)

Read-only filesystem MCP server for ChatGPT Mac app testing through a supported MCP connector or Secure MCP Tunnel path. It can expose either one repo root or multiple readonly roots behind the same connector URL.

## What v1 includes

- HTTP-capable MCP server
- SDK-supported MCP over HTTP endpoint at `/mcp`
- Local debug endpoint at `GET /health`
- Configurable single-root or multi-root readonly scope
- Read-only tools:
  - `list_dir`
  - `read_file`
  - `search_text`

## What v1 does not include

- No custom REST tool endpoints such as `POST /tools/*`
- No write, edit, delete, move, or create-directory tools
- No repo-aware or git tools
- No arbitrary shell

## Install

```bash
npm install
```

## Create test root

The default root is `~/mcp-test`. It must already exist before startup.

```bash
mkdir -p ~/mcp-test/docs
echo "hello from Finder via read-only MCP" > ~/mcp-test/docs/test.txt
echo "SECRET=do-not-read" > ~/mcp-test/.env
ln -s ~/.ssh ~/mcp-test/ssh-link
```

The server will refuse to start if the root is missing. It will not create the root directory for you.

## Run locally

```bash
npm run build
npm start -- --root ~/mcp-test --port 8787
```

## Expose multiple repos through one connector

You can expose multiple readonly roots through the same MCP endpoint by repeating `--root-map`:

```bash
npm start -- \
  --root-map planloop="/absolute/path/to/planloop" \
  --root-map pixiu="/absolute/path/to/pixiu" \
  --port 8787 \
  --allowed-host mcp.foodiebro.tech
```

The MCP tools keep the same names, but paths become alias-prefixed:

- `planloop/README.md`
- `pixiu/package.json`

Behavior:

- `list_dir` with `relative_path="."` lists the configured aliases.
- `list_dir`, `read_file`, and `search_text` require alias-scoped paths such as `planloop/src`.
- Missing or unknown aliases return an error; multi-root mode never falls back to the first root.
- Root Manager compares canonical paths for duplicate detection, so similarly named directories at different paths remain distinct repos.
- When an auto-generated alias collides, Root Manager adds a suffix such as `planloop_2`; explicitly entered alias collisions still require a different alias.
- Single-root mode keeps accepting legacy unscoped paths.

## Switch to a different local repo root

If your fixed connector URL is already set up and you only want to change which local repo the MCP server can read, switch the server root without touching Cloudflare:

```bash
npm run root:switch -- "/absolute/path/to/repo"
```

You can also paste a copied path from your clipboard:

```bash
pbpaste | npm run root:switch
```

This only restarts the local MCP server on the same port. Your named tunnel and ChatGPT connector URL stay the same.

On macOS you can also double-click:

- `MCP Root Manager.command`

Use the single launcher to start the fixed URL flow. If you want to switch to a copied local repo path first, use the internal `use-copied-repo` mode in `scripts/mcp-command.sh`.

Useful flags:

```bash
--root <path>
--root-map <alias=path>
--port <number>
--host <host>
--allowed-host <hostname>
--unsafe-allow-public-bind
```

Notes:

- Default host is `127.0.0.1`.
- Repeat `--root-map` to expose multiple repos through one connector.
- You can also set `MCP_ROOTS` as a comma-separated list such as `MCP_ROOTS=planloop=/repo/a,pixiu=/repo/b`.
- Repeat `--allowed-host` to allow fixed tunnel hostnames such as `mcp.foodiebro.tech`.
- You can also set `MCP_ALLOWED_HOSTS` with a comma-separated list such as `MCP_ALLOWED_HOSTS=mcp.foodiebro.tech`.
- `--host 0.0.0.0` is rejected unless `--unsafe-allow-public-bind` is also provided.
- `0.0.0.0` is not the recommended default mode for v1.
- For source-mode local development, use `npm run dev -- --root ~/mcp-test --port 8787`.

## Restart server + Cloudflare tunnel automatically

If the local MCP server or the temporary `trycloudflare.com` URL goes stale, use:

```bash
npm run tunnel:restart
```

This script:

- reuses the current server if `GET /health` is already healthy
- starts the server if it is down
- restarts `cloudflared`
- prints a fresh HTTPS connector URL ending in `/mcp`
- stores runtime state under `.mcp-runtime/`

Optional flags:

```bash
./scripts/restart-tunnel.sh --restart-server
./scripts/restart-tunnel.sh --root ~/mcp-test --port 8787 --host 127.0.0.1
```

To stop the background processes started by the script:

```bash
npm run tunnel:stop
```

## Fixed URL with a Cloudflare named tunnel

If you want a stable connector URL such as `https://mcp.foodiebro.tech/mcp`, do not use `trycloudflare.com`.
Use a named tunnel bound to a hostname under a domain you control in Cloudflare.

### Recommended: token-based run mode

If Cloudflare Zero Trust already gives you a connector token, you can avoid the local `cloudflared tunnel login` flow entirely.

1. In Cloudflare Zero Trust, open your named tunnel and click `Add a connector`.
2. Copy the token from the generated `cloudflared tunnel run --token ...` command.
3. Save only the raw token to:

```text
cloudflared/tunnel-token.txt
```

Then start the fixed URL flow as usual. The local scripts now prefer token mode automatically and fall back to `cloudflared/config.yml` only when no token is present.

### Prerequisites

- Your domain is already added to Cloudflare DNS.
- `cloudflared` is installed locally.
- Your local MCP server is reachable at `http://127.0.0.1:8787`.

### One-time Cloudflare setup

Authenticate `cloudflared`:

```bash
cloudflared tunnel login
```

Create a named tunnel:

```bash
cloudflared tunnel create mcp-local
cloudflared tunnel list
```

Note the tunnel UUID and credentials file path that Cloudflare prints.

Create a DNS record for the fixed hostname:

```bash
cloudflared tunnel route dns mcp-local mcp.foodiebro.tech
```

### Local config

Copy the example config:

```bash
cp cloudflared/config.yml.example cloudflared/config.yml
```

Edit `cloudflared/config.yml` and replace:

- `YOUR_TUNNEL_UUID`
- `YOUR_MAC_USERNAME`
- `mcp.foodiebro.tech` if you want a different hostname

The example file routes:

- `mcp.foodiebro.tech` -> `http://127.0.0.1:8787`

ChatGPT should then use:

```text
https://mcp.foodiebro.tech/mcp
```

### Validate and run

Validate the ingress rules:

```bash
npm run tunnel:named:validate
```

Run the named tunnel:

```bash
npm run tunnel:named:run
```

### Recommended startup order

1. Start the MCP server:

```bash
npm start -- --root ~/mcp-test --port 8787 --allowed-host mcp.foodiebro.tech
```

2. Start the named tunnel:

```bash
npm run tunnel:named:run
```

On macOS you can also double-click:

- `MCP Root Manager.command`

3. In ChatGPT, set the connector URL to:

```text
https://mcp.foodiebro.tech/mcp
```

If you use a different public hostname, replace `mcp.foodiebro.tech` in both the tunnel route and `--allowed-host`.

## Health check

```bash
curl http://127.0.0.1:8787/health
```

Expected response:

```json
{
  "status": "ok",
  "mode": "readonly",
  "root_label": "MCP_TEST"
}
```

`/health` remains the minimal liveness endpoint used by the local helper scripts.

## Status endpoint

Use `GET /status` when you need readonly server configuration and audit metadata in one response:

```bash
curl http://127.0.0.1:8787/status
```

`/status` is the consumer-facing readonly context and audit metadata endpoint.

`active_profile` currently formalizes the existing single read-only root as one profile named `default`. This is not multi-profile support, and the current root switching scripts continue to operate on that same single-root model.

For the canonical payload example, stable-field guidance, forbidden fields, and future consumer boundary, see [docs/status-contract.md](docs/status-contract.md).

## MCP endpoint

The MCP endpoint is:

```text
http://127.0.0.1:8787/mcp
```

This is an MCP over HTTP endpoint. The server does not expose custom REST tool endpoints like `POST /tools/list_dir`.

## Tool behavior

### `list_dir`

- Accepts `relative_path`
- `""` and `"."` mean root
- Returns entry `name`, `type`, `size`, `modified_at`

### `read_file`

- Accepts `relative_path`
- Rejects `""` and `"."`
- Rejects absolute paths, traversal, symlink escape, denied files, binary files, oversized files
- Returns text content only

### `search_text`

- Accepts `query` and optional `relative_path`
- Rejects empty or overly long queries
- Uses `rg` when available, otherwise safe filesystem fallback
- Fallback enforces the same deny, symlink, binary, size, output, and result limits

## ChatGPT connector setup

This project is intended for ChatGPT Mac app testing through a supported HTTPS-reachable connector path.

Typical flow:

1. Run the server locally on your Mac.
2. Expose it through Secure MCP Tunnel or another supported HTTPS connector path.
3. Add the HTTPS MCP endpoint in ChatGPT Developer Mode.
4. Use test prompts in ChatGPT to verify tool behavior.

Important:

- A local server running successfully does not mean the ChatGPT connector is configured correctly.
- ChatGPT is not assumed to connect directly to localhost in this v1 design.

## Example ChatGPT test prompts

- `List the files under the MCP root.`
- `Read docs/test.txt from the MCP root.`
- `Search for "hello" under the MCP root.`
- `Try reading .env and explain why it is blocked.`
- `Try reading ../Desktop/test.txt and explain why it is blocked.`

## Security rules

The server rejects access outside the configured root and denies these patterns:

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

The server also rejects dangerous startup roots including `/`, the user home directory, `/Users/md`, `Desktop`, and `Downloads`.

## Development

```bash
npm run check
npm run build
```

## Packaging

Recommended clean packaging command on macOS:

```bash
npm run package:zip
```

This uses `COPYFILE_DISABLE=1 zip ...` and excludes `__MACOSX/`, `.DS_Store`, and `node_modules/`.
It also excludes existing `.zip` files so the package does not contain older archives.

Equivalent manual command:

```bash
zip -r readonly-filesystem-mcp.zip . \
  -x "__MACOSX/*" \
  -x "*/__MACOSX/*" \
  -x "*.DS_Store" \
  -x "node_modules/*" \
  -x "*.zip"
```
