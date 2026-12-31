<p align="center">
  <img src="assets/brand-hook-g/app-icon-1024.png" width="112" alt="Grapple's app icon">
</p>

<h1 align="center">Grapple</h1>

<p align="center">
  An all-in-one AI app for your Mac that shows you exactly what it sends and what it costs.<br>
  Free and source available, by Tightwire Systems.
</p>

![A chat in Grapple, with its folder on the left and the receipt for the reply on the right](docs/release/screenshot.png)

Use Claude, DeepSeek, OpenAI, many more models through OpenRouter, or local models through Ollama, all in one place and with your own keys.

> **This is an early alpha.** Expect rough edges, and keep a backup of anything important.

## What it does

- **Receipts.** Every reply has one, with the tokens, the cost and the exact request that was sent.
- **Your files.** Chats are plain files in folders on your Mac. A model can read and write in a folder when you turn on Tools.
- **Web search and deep research**, with sources.
- **Threads.** Branch a chat from any reply, or redo it with another model.
- **Skills, memory and MCP servers**, so models know how you work and can use your other tools.
- **Lower costs.** Grapple reuses the provider's cache, trims noisy tool results and summarizes long chats.

## Install

You need a Mac with Apple silicon and macOS 14 or later.

1. Download the latest `.dmg` from [Releases](https://github.com/Tightwire-sys/Grapple-Desktop/releases).
2. Open it and drag Grapple to your Applications folder.
3. Open Grapple and connect a provider, or use a local model through Ollama.

Grapple checks GitHub for updates once a day. You can turn that off in Settings, About.

## Your keys and your data

Keys are stored in the macOS Keychain, never in a chat, a receipt or a log. Messages go straight from your Mac to the provider you chose, with no Grapple server in between. Grapple collects no usage data.

## Build it yourself

You need Node.js, Rust and Apple's Command Line Tools.

```bash
npm ci
npm run tauri dev
```

`npm run check` runs every test. The layout tests also need `npx playwright install chromium`.

## Feedback

Write to team@tightwiresystems.com, or use Settings, About, Send feedback.

## License

Grapple is source available under the [Functional Source License](LICENSE.md) (FSL-1.1-ALv2). You can read, use and change the code for anything except a competing commercial product or service. Each version becomes Apache 2.0 two years after its release.

The open source software Grapple is built with is listed in Settings, About, Credits.
