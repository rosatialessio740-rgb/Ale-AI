# Architecture

## Overview

ALE AI has three processes of interest:

1. The React interface, served by Vite in development or by the local runtime in preview and packaged builds.
2. The local runtime in `desktop/server`, which owns SQLite, the permission system, the planner, connectors, and model calls.
3. The Tauri 2 shell in `desktop/src-tauri`, which opens the Windows window and starts the bundled runtime.

The iPhone app is a separate SwiftUI client. It pairs with the desktop runtime or calls a model endpoint directly.

## Runtime

`desktop/server/index.ts` starts an HTTP server on port `47321`. By default it binds to `127.0.0.1`. It binds to the local network only when LAN pairing is enabled.

SQLite stores conversations, messages, memory, goals, reminders, notifications, spaces, permission rules, approval requests, guardian settings, connectors, jobs, documents, devices, and the audit log.

The UI token is issued only to a loopback bootstrap request. The agent token cannot call the user API. Paired devices use a one-time code that is stored as a hash.

## Models

The model client supports:

- Ollama at a configurable local URL
- An OpenAI-compatible HTTP API
- Anthropic
- Gemini

API keys are stored with AES-256-GCM. The master key lives in the data directory. Keys are never hardcoded.

When no model is ready, task-like messages go to the local planner. Ordinary chat returns setup guidance instead of a fabricated answer.

## Agent loop

The planner turns a request into visible steps. A step that changes files, opens a page, sends a message, or controls the computer waits for an approval. The executor runs the stored approved payload only after the action hash still matches.

If a required detail is missing, the run stops and asks a clarifying question.

Emergency stop increments a generation counter, aborts runs, stops pending approvals, kills tracked scripts, and stops the browser session.

## Permissions

Every action type starts in `ask` mode. The agent cannot approve requests, change permission rules, or change guardian settings. Those checks are enforced in the runtime, not only in the prompt.

`ale-core` recomputes the same action hash as the TypeScript runtime and can verify that a SQLite approval is still approved and unmodified.

## Browser and workspace

The browser service uses Playwright Chromium when it can launch. Otherwise it fetches HTTP pages and extracts text, and labels that mode.

The workspace is a directory under the data folder. Path resolution rejects absolute paths and `..` segments. Passwords and payment-like strings are redacted before text is sent to a model.

## Connectors

These connectors work locally without external accounts:

- Local files inside the workspace
- Markdown notes
- Local tasks
- Local calendar, with iCal export

IMAP/SMTP, Gmail and Google Calendar, and CalDAV stay marked `Not configured — requires credentials` until the user supplies them.

## Spaces

A space is a validated JSON definition, not arbitrary JavaScript. Starter templates cover a school planner, homework tracker, goal tracker, savings tracker, habit tracker, shopping list, project manager, and travel planner. If a model is connected, "Describe a space" asks the model for a definition. If not, ALE AI matches a starter template or says that a model is required.

## iPhone

The SwiftUI app draws Ale with `Canvas` and `TimelineView` in the same 16 states as the desktop. Pairing redeems a desktop code for a device token. Approvals are resolved through the desktop API.
