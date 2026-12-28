# ALE AI

Your personal AI companion.

ALE AI is a personal agent for conversation, planning, and careful action. It asks before important actions, keeps data on the computer by default, and can run a local model through Ollama without a paid API subscription.

The mascot, Ale, is an original character. ALE AI is not affiliated with Meta.

## What is in this repository

- `desktop/` — Tauri 2, React, TypeScript, and a local Node runtime with SQLite
- `desktop/src-tauri/` — Windows shell, NSIS installer configuration, and the `ale-core` Rust crate
- `ios/` — native SwiftUI iPhone app and Xcode project
- `.github/workflows/` — Windows installer build and unsigned iOS build

## Quick start on a development machine

Requirements: Node.js 22.13 or newer.

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:1420`. The local runtime listens on `127.0.0.1:47321`.

For a production-style preview of the same UI and runtime:

```bash
npm run build
npm run preview
```

Then open `http://127.0.0.1:47321`.

## Local model

Install [Ollama](https://ollama.com) and pull a model that fits the computer. The default preset for Windows 11 with 16 GB RAM and an NVIDIA GTX 1070 Ti is `qwen2.5:7b`.

```bash
ollama pull qwen2.5:7b
```

If Ollama is not running, chat still opens and explains how to connect a model. ALE AI does not invent a model reply.

## Tests

```bash
npm test
npm run typecheck
cargo test --manifest-path desktop/src-tauri/ale-core/Cargo.toml
cargo check --manifest-path desktop/src-tauri/Cargo.toml
```

## Installers

`ALE-AI-Setup.exe` is produced by the Windows workflow on `windows-latest`. It is not built on Linux.

`ALE-AI-unsigned.ipa` is produced by the iOS workflow on `macos-26-intel`. It is unsigned. Sign it with your own Apple credentials before installing it on an iPhone.

See [INSTALLATION.md](INSTALLATION.md), [ARCHITECTURE.md](ARCHITECTURE.md), [SECURITY.md](SECURITY.md), and [USER_GUIDE.md](USER_GUIDE.md).
