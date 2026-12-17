# StreamWindows for Equicord

Open Discord screen shares and cameras in separate windows, tile them across displays and save layouts for your next call.

This repository distributes the **unofficial user plugin** for Equicord’s **UserPluginInstaller**. It follows [stable StreamWindows releases](https://github.com/FrostByte404/StreamWindows/releases/latest).

**Using a regular build of Equicord or Vencord?** Use the [Windows or Mac installer](https://github.com/FrostByte404/StreamWindows#download) instead. Use one installation method at a time. If you already have StreamWindows, avoid installing a second copy.

## Install with UserPluginInstaller

You need an [Equicord development build](https://docs.equicord.org/installing/custom-plugin/#installing-plugins-via-userplugininstaller) on Discord desktop with Git and pnpm available. The standalone StreamWindows installer builds the regular client.

1. In **Settings → Plugins**, enable **UserPluginInstaller**.
2. Open **Settings → UserPlugins**. Paste this URL into **Install Plugin**.

   ```text
   https://github.com/FrostByte404/StreamWindows-Plugin
   ```

3. Select **Install**. Review the repository and the native code warning before confirming. The [Electron helper](native.ts) identifies stream popouts, lists displays, moves windows and controls fullscreen.
4. Let Equicord rebuild, then fully restart Discord and enable **StreamWindows**. Move over a watched video and click the split-window button. The default shortcut is **Ctrl + Alt + M** on Windows or **Control + Command + M** on Mac.

## Updates and support

Use the **UserPlugins** tab to review and apply updates. Restart Discord afterwards. The [sync workflow](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml) checks the latest stable release hourly. It verifies the source manifest and builds the plugin with Equicord before publishing changes here. [Source revision](.github/release.json) · [Tagged versions](https://github.com/FrostByte404/StreamWindows-Plugin/tags)

[Stream Manager guide](https://github.com/FrostByte404/StreamWindows/blob/main/docs/manager.md) · [Report a problem to StreamWindows](https://github.com/FrostByte404/StreamWindows/issues) · [Main project and AI disclosure](https://github.com/FrostByte404/StreamWindows)

The maintainer used ChatGPT and OpenAI Codex during development. Codex wrote substantial portions of the plugin, tests, documentation and distribution automation. StreamWindows runs without AI.
