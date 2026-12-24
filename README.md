# Grapple

Grapple is a Mac app for working with AI models. It shows you exactly what each message sent, what it cost, and what Grapple changed along the way.

It works with Claude, DeepSeek, OpenAI, many more models through OpenRouter, and local models through Ollama. You use your own keys, and your chats are files on your Mac.

**This is an early alpha.** Expect rough edges, and keep a backup of anything important.

## Install

You need a Mac with Apple silicon and macOS 14 or later.

1. Download the latest `.dmg` from [Releases](https://github.com/Tightwire-sys/Grapple-Desktop/releases).
2. Open it and drag Grapple to your Applications folder.
3. Open Grapple and connect a provider, or use a local model through Ollama.

Grapple checks GitHub for updates once a day. You can turn that off in Settings, About.

## Your keys and your data

- Keys are stored in the macOS Keychain. They're never in a chat, a receipt or a log.
- Messages go straight from your Mac to the provider you chose. Grapple has no server in between.
- Every reply has a receipt with the exact request that was sent.
- Grapple collects no usage data.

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
