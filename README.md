# StreamWindows for Vencord and Equicord

[![Sync and client builds](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml/badge.svg?branch=main)](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml)

Open a screen share you’re watching and a live webcam in separate windows. Snap the webcam to a corner of the share, tile videos across monitors or save the layout for your next call.

This repository contains the **unofficial StreamWindows user plugin** for Vencord and Equicord on Windows 10 or 11 with Discord desktop (Electron). Web, mobile and Phoenix are unsupported. Choose one installation method. If you already have StreamWindows, [update the existing copy](#updates-and-support).

[Latest stable release](https://github.com/FrostByte404/StreamWindows/releases/latest) · [Version and source commit in this repository](.github/release.json) · [Verified client builds](https://github.com/FrostByte404/StreamWindows/blob/main/docs/compatibility.md#what-the-checks-cover)

## Choose an installation method

Use this repository for **UserPlugins** or a direct source build. For a standalone Windows installer and its checksum, use the [main project’s download page](https://github.com/FrostByte404/StreamWindows#download).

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

3. Select **Install**. Review the repository and native code warning before confirming. The [Electron helper](native.ts) identifies popouts, lists displays and handles placement, webcam snapping, pins and fullscreen.
4. Let your client rebuild. Quit Discord completely from the Windows tray, reopen it and enable **StreamWindows** in **Plugins**.

## Vencord from source

Follow [Vencord’s custom plugin prerequisites](https://docs.vencord.dev/installing/custom-plugins/) first. Quit Discord before changing its active build. Run both commands from the root of your existing Vencord source checkout.

```sh
git clone https://github.com/FrostByte404/StreamWindows-Plugin src/userplugins/StreamWindows-Plugin
pnpm build
```

Fully quit and reopen Discord to load the native helper. Enable **StreamWindows** under **Settings → Plugins**. This method works without an additional plugin manager.

## Open Stream Manager

1. Focus Discord outside a text field and press **Ctrl + Alt + M**, or choose **Open Stream Manager** in StreamWindows settings. Check the version on **Advanced**.
2. Join a call and start watching a screen share, or use another participant’s live camera. Move over a video to reveal its split-window button. Choose **Pop out** or **Pop out all**.
3. To [snap a webcam to a share](https://github.com/FrostByte404/StreamWindows/blob/main/docs/manager.md#snap-a-webcam-to-a-share), turn **Auto-tile** off and **Snap to edges** on. Drag the camera to an inside corner of the share. Use Stream Manager’s **Pin** control while attached. Changing the camera pin elsewhere can lose that setting when you drag it away.

**Return all** puts the videos back in Discord. StreamWindows never joins a call or starts watching a share for you.

## Updates and support

If you installed through **UserPlugins**, use that tab to review and apply updates. For an [installer-managed copy](https://github.com/FrostByte404/StreamWindows/blob/main/docs/setup.md#updating-streamwindows), use the new Windows installer. For a direct Vencord clone, quit Discord and run both commands from the same Vencord source folder.

```sh
git -C src/userplugins/StreamWindows-Plugin pull --ff-only
pnpm build
```

Fully restart Discord after updating. If the manager shows the old version or the helper is missing, [check the active build](https://github.com/FrostByte404/StreamWindows/blob/main/docs/setup.md#the-manager-is-missing-or-empty).

### Where the files come from

The [sync workflow](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml) checks the latest stable release after publication and hourly as a fallback. It verifies the file list and builds a changed plugin with both clients. Manual runs, pushes and pull requests also test the optional Vencord installer. Only eligible runs on `main` publish the tested files and [version tag](https://github.com/FrostByte404/StreamWindows-Plugin/tags) together.

The [release mapping](.github/release.json) records the source tag, commit and plugin tree. A README edit can move this repository’s `main` beyond that tag. Updating the repository does not update Discord on your computer. Propose plugin changes in the [StreamWindows source folder](https://github.com/FrostByte404/StreamWindows/tree/main/streamWindows).

[Stream Manager guide](https://github.com/FrostByte404/StreamWindows/blob/main/docs/manager.md) · [Report a problem to StreamWindows](https://github.com/FrostByte404/StreamWindows/issues/new/choose) · [Main project and AI disclosure](https://github.com/FrostByte404/StreamWindows)

The maintainer used ChatGPT and OpenAI Codex during development. Codex wrote substantial portions of the plugin, tests, documentation and distribution automation. Claude Code also reviewed changes in the main project. StreamWindows runs without AI.
