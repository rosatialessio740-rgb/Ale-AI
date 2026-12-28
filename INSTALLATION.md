# Installation

## Development preview

1. Install Node.js 22.13 or newer.
2. From the repository root, run `npm install`.
3. Run `npm run dev` and open `http://127.0.0.1:1420`.

The preview uses the same runtime as the desktop app: SQLite, permissions, chat, spaces, and the agent planner.

## Windows 11

The Windows app is built with Tauri 2 and packaged as an NSIS installer named `ALE-AI-Setup.exe`.

Build it on Windows, or use the GitHub Actions workflow `Build Windows`:

```powershell
npm ci
npm run icons
Copy-Item (Get-Command node).Source desktop\src-tauri\resources\node.exe -Force
cd desktop
npm run tauri -- build --bundles nsis
```

The workflow copies the runner's `node.exe` into the app resources so the installed app can start the local runtime without a separate Node install. The checked-in `desktop/src-tauri/resources/node.exe` is a placeholder and is replaced during that Windows build. Do not treat the placeholder as a working Node binary.

After installation:

1. Start ALE AI.
2. Finish the guardian setup.
3. Optional: install Ollama, run `ollama pull qwen2.5:7b`, and leave Ollama running.

For a GTX 1070 Ti, start with the Qwen 2.5 7B preset in Settings. If Ollama reports that the GPU is out of memory, lower the GPU layer count.

Opening applications and listing windows are Windows features. On Linux and macOS those actions report that they need Windows and do not launch anything.

## iPhone

The iPhone app is in `ios/`.

1. On a Mac with Xcode, open `ios/ALEAI.xcodeproj`.
2. Select your signing team.
3. Run the app on an iPhone or simulator.

The macOS workflow builds an unsigned archive and packages `ALE-AI-unsigned.ipa`. That file is not signed and will not install on an iPhone until you sign it with your own credentials.

To connect the phone to the Windows app:

1. In desktop Settings, create a pairing code. ALE AI turns on local-network pairing immediately and shows the computer's LAN address.
2. If Windows Firewall asks, allow ALE AI / Node.js on Private networks, or allow inbound TCP port `47321`.
3. On the iPhone, scan the QR code or enter the computer address, port `47321`, and the pairing code.

The phone can also talk directly to an Ollama or OpenAI-compatible endpoint. Direct mode does not use the desktop permission system.

## Browser agent

If Playwright Chromium is installed, ALE AI opens pages in an isolated Chromium session and can show a screenshot preview.

```bash
npx playwright install chromium
```

If Chromium is not available, opening a page uses a labeled HTTP fetch and text extraction instead. Click and type need Chromium.
