<p align="center">
  <img src="docs/release/readme/banner.png" alt="Grapple. See what was sent. See what it cost. Beside it, a receipt for one reply: the model, the tokens, the price of each and a total of 0.22¢.">
</p>

**Grapple is a Mac app for working with AI models.** Bring your own keys for Claude, DeepSeek, OpenAI and OpenRouter, or run models on your own Mac with Ollama. Every reply comes with a receipt.

[**Visit the website**](https://tightwiresystems.com/grapple.html), [**download for Mac**](https://github.com/Tightwire-sys/Grapple-Desktop/releases/latest) (Apple silicon, macOS 14 or later), or [build it yourself](#build-it-yourself). It's free and source available, by Tightwire Systems.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/release/readme/app-dark.png">
  <img src="docs/release/readme/app-light.png" alt="A chat in Grapple, with its folder on the left and the receipt for the reply on the right">
</picture>
</p>

> [!NOTE]
> This is an early alpha. Expect rough edges, and keep a backup of anything important.

## Open a receipt and check

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/release/readme/request-dark.png">
  <img align="right" width="346" src="docs/release/readme/request-light.png" alt="The What was sent section of a receipt, showing the address, the headers and the raw request">
</picture>

A receipt shows the model, the tokens, the price and the time each step took. Open it further and you can read the request itself, exactly as it left your Mac.

If Grapple trimmed a noisy tool result or summarized older messages, the receipt says so, with the numbers.

Your key is never on it.

<br clear="both">

## More than a chat window

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/release/readme/files.svg" width="44" alt=""><br><b>Works in your folders</b><br>Chats are files on your Mac. Turn on Tools and a model can read and write next to them. You approve each change first.</td>
    <td width="50%" valign="top"><img src="docs/release/readme/web.svg" width="44" alt=""><br><b>Looks things up</b><br>Search the web in any chat, or start deep research with a plan you approve and a spending limit you set.</td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/release/readme/threads.svg" width="44" alt=""><br><b>Branches</b><br>Start a thread from any reply, or redo a reply with a different model, without losing your place.</td>
    <td valign="top"><img src="docs/release/readme/memory.svg" width="44" alt=""><br><b>Learns how you work</b><br>Give it memory, skills and MCP servers, so models know your habits and can use your other tools.</td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/release/readme/costs.svg" width="44" alt=""><br><b>Spends less</b><br>Grapple reuses the provider's cache, trims noisy tool results and summarizes long chats.</td>
    <td valign="top"><img src="docs/release/readme/dictation.svg" width="44" alt=""><br><b>Takes dictation</b><br>Talk instead of typing. Speech is turned into text on your Mac, not on a server.</td>
  </tr>
</table>

## Your keys and chats stay with you

Keys are kept in the macOS Keychain, never in a chat, a receipt or a log. Messages go straight from your Mac to the provider you chose, with no Grapple server in between. Grapple collects no usage data.

It checks GitHub for updates once a day, and you can turn that off in Settings, About.

## Build it yourself

You need Node.js, Rust and Apple's Command Line Tools.

```bash
npm ci
npm run tauri dev
```

`npm run check` runs every test. The layout tests also need `npx playwright install chromium`.

## Feedback and license

Write to team@tightwiresystems.com, or use Settings, About, Send feedback.

The code is under the [Functional Source License](LICENSE.md) (FSL-1.1-ALv2). You can read, use and change it for anything except a competing commercial product or service. Each version becomes Apache 2.0 two years after its release.
