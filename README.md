<h1 align="center">DeepSeek V4 for Copilot Chat</h1>

<p align="center">
  <!-- marketplace-readme:remove-start -->
  <a href="https://github.com/DimQ1/deepseek-v4-for-copilot/releases/latest"><img src="https://img.shields.io/badge/GitHub%20Releases-Download%20VSIX-181717?logo=github&style=for-the-badge" alt="Download the latest VSIX from GitHub Releases"></a>
  <br/>
  <!-- marketplace-readme:remove-end -->
  <img src="https://img.shields.io/github/v/release/DimQ1/deepseek-v4-for-copilot?style=for-the-badge&label=Version" alt="Version" />
</p>

<p align="center">
  English |
  <a href="https://github.com/Vizards/deepseek-v4-for-copilot/blob/main/README.zh-cn.md">简体中文</a>
</p>

**Pick DeepSeek V4 from the Copilot Chat model picker — and keep everything else Copilot already gives you.**

<p align="center">
  <img src="resources/screenshots/01-picker.png" alt="DeepSeek V4 Flash, Flash Vision Exp, and Pro in the Copilot Chat model picker, alongside the Thinking Effort menu" width="800">
</p>

Love DeepSeek's price-performance but don't want to give up GitHub Copilot's agent mode, tool calling, and polished UI? This extension adds **DeepSeek V4.1 Flash and other DeepSeek models** to the Copilot Chat model selector — with **native vision or Vision Proxy**, **thinking mode**, and your own API key.

## Why this extension?

- **Don't replace Copilot — power it up.** No new sidebar, no new chat UI to learn. Just a new model in the picker you already use.
- **Agent mode, tool calling, instructions, MCP, skills — all of it still works.** Copilot's entire stack, now running on DeepSeek.
- **Two ways to work with images.** V4.1 Flash and Flash Vision Exp receive image attachments natively. V4 Flash and Pro keep their existing text context while a configurable Vision Proxy turns images into descriptions.
- **BYOK, pay DeepSeek directly.** Your API key, your bill, your rate limits. Stored in the OS keychain, never on disk.

## Features

### DeepSeek models in the model picker
With an API key on the official endpoint, the picker discovers chat models, token limits, image support, and thinking effort from [DeepSeek's `/models` catalog](https://api-docs.deepseek.com/api/list-models/). The extension checks for updates periodically and keeps the bundled entries (Flash, Pro, and the legacy Flash aliases) for offline use and custom endpoints.

### Native Vision and Vision Proxy
Choose the image path that fits the conversation:

- **DeepSeek V4.1 Flash and Flash Vision Exp** handle image attachments natively, without Vision Proxy.
- The **DeepSeek V4 Flash and Pro** entries use Vision Proxy: an image-capable model first describes each attachment, then the main DeepSeek model receives the description with the conversation. Auto mode selects Flash Vision Exp when available, while an explicitly configured VS Code model or API endpoint remains supported.

[Context caching](https://api-docs.deepseek.com/guides/kv_cache/) is automatic on DeepSeek. The provider sends tools in a stable order on the official API and reports cache hits and misses from the API's usage data. Adding or removing tools can still invalidate a cached prefix. With thinking and tools enabled, it replays the reasoning from earlier assistant turns. If Copilot requires a tool call, the provider disables thinking for that request, as required by the API.

The client retries HTTP `429`, `500`, and `503` once before streaming starts. It respects `Retry-After` and reports the error immediately if the requested wait exceeds 10 seconds. An interrupted stream is not retried automatically.

<p align="center">
  <img src="resources/screenshots/03-vision.png" alt="Dropping an image into Copilot Chat and DeepSeek responding to it via the vision proxy" width="800">
</p>

### Thinking Mode and Effort Control
Supports DeepSeek's thinking mode and `reasoning_content`. `none` disables thinking mode; `low`, `high` (default), and `max` set the thinking effort.

### Inherits Every Copilot Capability
Because this plugs into Copilot's native provider API, you get the full stack for free:
- **Agent mode** — autonomous multi-step tasks
- **Tool calling** — file edits, terminal, workspace search, Git, tests
- **Instructions & skills** — all your `.instructions.md`, `AGENTS.md`, and skills just work
- **Prompt caching stats** — DeepSeek's cache hit rate logged in the output channel so you can see the savings

<p align="center">
  <img src="resources/screenshots/04-agent.png" alt="DeepSeek V4 Pro running Copilot's agent mode with tool calls" width="800">
</p>

### Secure by Default
API key lives in VS Code's `SecretStorage` (OS keychain on macOS / Windows / Linux). Never in `settings.json`, never in your Git history.

### Zero Runtime Dependencies
Pure VS Code API + Node.js built-ins. No Python, no Docker, no local proxy server to babysit.

## Getting Started

### Prerequisites

- VS Code 1.116 or later. This extension relies on non-public Copilot Chat APIs that may break on newer VS Code versions — [report an issue](https://github.com/Vizards/deepseek-v4-for-copilot/issues) if you hit one.
- GitHub Copilot subscription (Free / Pro / Enterprise — the free tier works)
- DeepSeek API key from [platform.deepseek.com](https://platform.deepseek.com), or a compatible provider token when using a custom `deepseek-copilot.baseUrl`

### Install or update from GitHub

This fork distributes its VSIX through [GitHub Releases](https://github.com/DimQ1/deepseek-v4-for-copilot/releases/latest), without requiring the VS Code Marketplace or Open VSX. In VS Code, **DeepSeek: Check for Updates on GitHub** opens the same page.

- **Manual:** download the `.vsix`, then run **Extensions: Install from VSIX...** in VS Code and reload the window.
- **PowerShell:** download [Update-DeepSeekCopilot.ps1](https://github.com/DimQ1/deepseek-v4-for-copilot/releases/latest/download/Update-DeepSeekCopilot.ps1), or run it from a checkout:

  ```powershell
  .\scripts\Update-DeepSeekCopilot.ps1
  ```

  The updater uses `code` on your `PATH` (`-Insiders` uses `code-insiders`), checks the GitHub asset's SHA-256, and never reinstalls or downgrades an up-to-date extension. Pass `-WhatIf` to preview without installing. To stay on this fork, disable Marketplace auto-updates for this extension in VS Code.

### Usage

1. Run **DeepSeek: Set API Key** from the Command Palette (`Cmd+Shift+P`)
2. Paste your key or compatible provider token (official DeepSeek keys usually start with `sk-`)
3. Open Copilot Chat, click the model picker, and choose **DeepSeek V4.1 Flash** or **DeepSeek V4 Pro**
4. That's it — chat away

## Models

| Model Entry | Image Handling | Thinking Effort | Official API Status |
|---|---|---|---|
| **DeepSeek V4.1 Flash** | Native image input | `none` / `low` / `high` / `max` | Available via `deepseek-flash` |
| **DeepSeek V4 Pro** | Vision Proxy | `none` / `low` / `high` / `max` | API services continue; billing method unchanged |
| **DeepSeek V4 Flash** | Vision Proxy | `none` / `low` / `high` / `max` | Model retired; legacy name still accepted |
| **DeepSeek V4 Flash Vision Exp** | Native image input | `none` / `low` / `high` / `max` | Model retired; legacy name still accepted |

On the official API, both legacy model names (`deepseek-v4-flash` and `deepseek-v4-flash-vision-exp`) route to DeepSeek-V4.1-Flash and use Flash pricing.

All four entries support thinking mode, tool calling, and 1M token context. See the official [Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/) documentation for retirement, routing, and billing details.

## Settings

| Setting | Default | Description |
|---|---|---|
| `deepseek-copilot.baseUrl` | `https://api.deepseek.com` | API endpoint — change for self-hosted / proxied deployments |
| `deepseek-copilot.requestHeaders` | `{}` | Custom headers for chat completions. [Configuration guide](https://github.com/Vizards/deepseek-v4-for-copilot/blob/main/docs/settings/request-headers.en.md) |
| `deepseek-copilot.maxTokens` | `0` | Max output tokens (`0` = API default). Capped at the model's limit on the official API |
| `deepseek-copilot.modelIdOverrides` | prefilled official ID map | API model IDs to send for each DeepSeek model entry. Change only for compatible third-party APIs with different model names |
| `deepseek-copilot.debugMode` | `minimal` | Diagnostic mode: `minimal` for token usage only, `metadata` for privacy-preserving logs, or `verbose` for full request dumps and pipeline snapshots under extension global storage. Full dumps may include sensitive prompt text, tool schemas, file snippets, and image descriptions. Use `DeepSeek: Open Request Dumps Folder` to open the dump location |
| `deepseek-copilot.visionModel` | *(auto)* | Vision Proxy used by V4 Flash and Pro. Auto mode selects Flash Vision Exp when available; configure another VS Code model or API endpoint with `DeepSeek: Configure Vision Proxy` |
| `deepseek-copilot.visionPrompt` | *(built-in)* | Prompt used by V4 Flash/Pro's Vision Proxy to describe image attachments. It does not affect native V4.1 Flash or Flash Vision Exp requests |
| `deepseek-copilot.toolsLimitBehavior` | `trim` | What to do when more tools are enabled than `deepseek-copilot.toolsLimit` allows (no effect while the limit is `0`): `trim` sends a deterministic subset (recently used tools and `activate_*` first, then VS Code order) and shows a one-time notice; `error` fails the request. [Details](https://github.com/Vizards/deepseek-v4-for-copilot/blob/main/docs/notices/tool-budget.en.md) |
| `deepseek-copilot.toolsLimit` | `0` | Maximum functions per request; `0` sends every enabled tool. The official API publishes no tool-count limit; set one only for a compatible endpoint that rejects large tool lists |
| `deepseek-copilot.sendUserId` | `false` | Send a stable random `user_id` so DeepSeek isolates context cache and scheduling per user. Not derived from personal data |
| `deepseek-copilot.experimental.stabilizeToolList` | `false` | Experimental. Tries to pre-activate VS Code/Copilot virtual tools so the DeepSeek API `tools` parameter is more complete and stable across turns. May improve context-cache hit rate when enabled tools change between turns. Can increase input tokens because more function definitions may be included; cache-hit input tokens are cheaper but still count toward usage. Usually leave it off with 64 or fewer enabled tools unless the tool list still changes across turns |

Thinking Effort is configured from Copilot Chat's model picker for each DeepSeek model.

Example `settings.json` override for compatible API proxies:

```json
{
  "deepseek-copilot.modelIdOverrides": {
    "deepseek-flash": "your-v4.1-flash-model-id",
    "deepseek-v4-flash": "your-flash-model-id",
    "deepseek-v4-pro": "your-pro-model-id",
    "deepseek-v4-flash-vision-exp": "your-vision-model-id"
  }
}
```

## Compared to alternatives

| | This extension | Local proxy (e.g. LiteLLM) | Standalone DeepSeek extensions |
|---|---|---|---|
| Works inside Copilot Chat | ✅ | ✅ | ❌ separate UI |
| Agent mode, tools, skills | ✅ | ✅ | ⚠️ reimplemented |
| Vision support | ✅ native + proxied | ❌ | ❌ |
| No extra process to run | ✅ | ❌ | ✅ |
| One-click install | ✅ | ❌ | ✅ |
| API key in OS keychain | ✅ | ❌ | ⚠️ varies |

## License

[MIT](LICENSE)
