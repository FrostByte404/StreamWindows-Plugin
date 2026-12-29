# StreamWindows for Vencord and Equicord

[![Sync and client builds](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml/badge.svg?branch=main)](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml)

Open Discord screen shares and cameras in separate windows, tile them across displays and save layouts for your next call.

This is the **unofficial user plugin** for Discord desktop on Windows. Both clients use the same repository and [stable StreamWindows releases](https://github.com/FrostByte404/StreamWindows/releases/latest). Choose one installation method. Avoid adding a second copy if StreamWindows is already installed.

| Your setup | Install method |
| --- | --- |
| Regular Vencord or Equicord | [Windows installer](https://github.com/FrostByte404/StreamWindows#download) |
| Vencord built from source | [Clone the plugin directly](#vencord-from-source) or use [nin0’s optional installer](#install-with-userplugininstaller) if you already have it |
| Equicord development build | [Use the bundled UserPluginInstaller](#install-with-userplugininstaller) |

## Install with UserPluginInstaller

You need Git and pnpm. [Equicord development builds](https://docs.equicord.org/installing/custom-plugin/#installing-plugins-via-userplugininstaller) include the installer. On Vencord, [nin0’s UserpluginInstaller](https://git.nin0.dev/userplugins/userplugininstaller) is a separate community plugin. If it is missing, use the direct instructions below.

1. In **Settings → Plugins**, enable **UserPluginInstaller**.
2. Open **Settings → UserPlugins**. Paste this URL into **Install Plugin**.

   ```text
   https://github.com/FrostByte404/StreamWindows-Plugin
   ```

3. Select **Install**. Review the repository and the native code warning before confirming. The [Electron helper](native.ts) identifies stream popouts, lists displays, moves windows and controls fullscreen.
4. Let your client rebuild, then fully restart Discord and enable **StreamWindows**. Move over a watched video and click the split-window button. The default shortcut is **Ctrl + Alt + M**.

## Vencord from source

Follow [Vencord’s custom plugin prerequisites](https://docs.vencord.dev/installing/custom-plugins/) first. From the root of your existing Vencord source checkout, run

```sh
git clone https://github.com/FrostByte404/StreamWindows-Plugin src/userplugins/StreamWindows-Plugin
pnpm build
```

Fully quit and reopen Discord to load the native helper. Enable **StreamWindows** under **Settings → Plugins**. This method works without an additional plugin manager.

## Updates and support

If you installed through **UserPlugins**, use that tab to review and apply updates. For a direct Vencord clone, run these commands from the same Vencord source folder.

```sh
git -C src/userplugins/StreamWindows-Plugin pull --ff-only
pnpm build
```

Restart Discord after updating. The [sync workflow](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml) checks the latest stable release when requested after publication and on an hourly schedule. GitHub may delay scheduled runs. Manual runs and pull requests also check the optional Vencord installer. Only a run on `main` can publish the verified plugin tree and tag together. It verifies the source manifest and builds the plugin with both Vencord and Equicord before publishing changes here. [Source revision](.github/release.json) · [Tagged versions](https://github.com/FrostByte404/StreamWindows-Plugin/tags)

[Stream Manager guide](https://github.com/FrostByte404/StreamWindows/blob/main/docs/manager.md) · [Report a problem to StreamWindows](https://github.com/FrostByte404/StreamWindows/issues/new/choose) · [Main project and AI disclosure](https://github.com/FrostByte404/StreamWindows)

The maintainer used ChatGPT and OpenAI Codex during development. Codex wrote substantial portions of the plugin, tests, documentation and distribution automation. StreamWindows runs without AI.
