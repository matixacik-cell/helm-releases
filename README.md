<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" width="80" height="80" alt="The Tinihero logo">
  </picture>
</p>

<h1 align="center">Tinihero</h1>

<h3 align="center">The open source app that runs the AI models you pick, and lets them work on your computer.</h3>

<p align="center">Use DeepSeek, Kimi, GLM, MiniMax or Qwen with your own key. The app is free.</p>

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="assets/hero-phone.webp">
    <img src="assets/hero.webp" width="1000" alt="Tinihero was asked to get a guesthouse’s home page ready for winter. The finished page is open in the app.">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/matixacik-cell/tinihero/releases/latest"><img src="assets/download-mac.png" height="46" alt="Download for Mac"></a>
  &nbsp;
  <a href="https://github.com/matixacik-cell/tinihero/releases/latest"><img src="assets/download-windows.png" height="46" alt="Download for Windows"></a>
</p>

<p align="center">Take the <code>.dmg</code> file for a Mac with an Apple chip, or the <code>.exe</code> file for 64-bit Windows.<br><a href="#opening-it-the-first-time">Opening it the first time</a></p>

<p align="center"><a href="https://tinihero.com">tinihero.com</a></p>

## Start with a Chinese model

DeepSeek, Kimi, GLM, MiniMax and Qwen come first in the list. Paste your own key and pick one. If you already pay for Claude or ChatGPT, sign in with that plan.

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="assets/models-phone.webp">
    <img src="assets/models.webp" width="1000" alt="The model menu in Tinihero. DeepSeek, Kimi, MiniMax and GLM models are at the top.">
  </picture>
</p>

## It uses your computer for you

Tinihero opens your apps, clicks and types, and it is fast. On a Mac it has its own pointer, so yours stays where you left it. Choose Ask for approval, and it asks before it deletes anything. Press Esc and it stops.

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="assets/computer-phone.webp">
    <img src="assets/computer.webp" width="1000" alt="A bookings page. The green pointer named Tinihero has moved a guest to The Loft and typed a note.">
  </picture>
</p>

## Give the small jobs to Heroes

A Hero is a helper with one job. It remembers what you tell it, works to a schedule, and can watch a website, an inbox or a GitHub project. It asks before it sends an email. Heroes work while your computer is on and Tinihero is open.

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="assets/heroes-phone.webp">
    <img src="assets/heroes.webp" width="680" alt="A Hero called Iris answers booking emails. It read the inbox at 8:00 and asks for a yes before it sends a reply.">
  </picture>
</p>

## Use a model on your own computer

Run a model in Ollama or LM Studio, then give Tinihero its address and name. It shows up in the same menu as the others.

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="assets/local-phone.webp">
    <img src="assets/local.webp" width="1000" alt="The Your server form in Settings, filled in with a local address and the model name qwen3-coder.">
  </picture>
</p>

## Take it back with Undo

See every line it changed in your files. If you don’t like it, put the files back.

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="assets/undo-phone.webp">
    <img src="assets/undo.webp" width="1000" alt="The Changes panel with the lines the AI changed in two files, and the button Undo changes.">
  </picture>
</p>

## Also in the app

- A browser next to your chat. The AI can open pages, read them and click.
- PDFs, pictures and spreadsheets open next to the chat too.
- A light look and a dark look.
- It updates itself.

## Opening it the first time

Tinihero does not have a paid Apple or Microsoft certificate yet, so your computer checks with you once.

**On a Mac**

1. Open the file you downloaded and drag Tinihero into Applications.
2. Open Tinihero. Your Mac says it cannot check the app. Close that message.
3. Open System Settings, then Privacy & Security. Scroll down and click **Open Anyway**.
4. Type your Mac’s password if it asks, then click **Open**.

You need an Apple chip (M1 or newer) and macOS 13 or later.

**On Windows**

1. Open the file you downloaded.
2. If you see “Windows protected your PC”, click **More info**.
3. Click **Run anyway**. Tinihero installs for your user only, so no admin password is needed.

You need 64-bit Windows. To use a Claude plan there, install [Git for Windows](https://git-scm.com/downloads/win) too.

## What it costs

The app is free. You pay the company that makes your model, at its own price. Tinihero adds nothing on top.

## Run from source

Install Node.js 26 and Git. On a Mac, install the Xcode command line tools. On Windows, use the Visual Studio build tools for C++.

```sh
npm ci
npm run dev
```

Connect your AI provider in Settings. The provider can receive your messages and the files your AI reads. Use a project you trust.

## Build and check

```sh
npm run typecheck
npm run build
npm test
```

The build goes in `out/`. To build the optional native tools, install Rust and run `npm run native:build`.

## Licence

Tinihero uses the [Apache License 2.0](LICENSE). See [third-party notices](docs/THIRD_PARTY_NOTICES.md) for libraries, icons and skills.

<sub>Photos from Unsplash by Tyssul Patel, Paul Earle, Tanvi Malik, Ales Krivec and Greg Shield. The app pictures are captures of Tinihero with made-up names.</sub>
