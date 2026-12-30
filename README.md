<p align="center">
  <img src="https://raw.githubusercontent.com/FrostByte404/StreamWindows/main/docs/stream-layout.svg" width="100%" alt="StreamWindows for Discord. Two screen shares and a webcam arranged across monitors.">
</p>

<p align="center">
  <strong>Plugin source for Vencord and Equicord</strong><br>
  Windows 10 or 11 · Discord desktop · Unofficial user plugin
</p>

<p align="center">
  <a href="#install-with-userplugininstaller">UserPlugins</a> ·
  <a href="#vencord-from-source">Vencord from source</a> ·
  <a href="#updates-and-support">Updates</a> ·
  <a href="https://github.com/FrostByte404/StreamWindows#download">Windows installer</a>
</p>

## Choose an installation method

If you use a regular Vencord or Equicord build, [get the Windows installer](https://github.com/FrostByte404/StreamWindows#download). Use this repository for a client you build from source. Install one copy and [update it the same way](#updates-and-support).

## Install with UserPluginInstaller

Copy this repository address into **Settings → UserPlugins → Install Plugin**.

```text
https://github.com/FrostByte404/StreamWindows-Plugin
```

You need Git and pnpm. [Equicord development builds](https://docs.equicord.org/installing/custom-plugin/#installing-plugins-via-userplugininstaller) include UserPluginInstaller. On Vencord, use [nin0’s optional installer](https://git.nin0.dev/userplugins/userplugininstaller) or [clone the plugin directly](#vencord-from-source).

1. Enable **UserPluginInstaller** under **Settings → Plugins** if the UserPlugins tab is missing.
2. Select **Install**. Review the repository and native code warning before confirming. The [Electron helper](native.ts) handles displays, window placement, webcam snapping, pins and fullscreen.
3. Let the build finish. Choose **Quit Discord** in the Windows tray, reopen Discord and enable **StreamWindows** in **Plugins**.

## Vencord from source

Follow [Vencord’s custom plugin prerequisites](https://docs.vencord.dev/installing/custom-plugins/) first. Quit Discord before changing its active build. Run both commands from the root of your existing Vencord source checkout.

```sh
git clone https://github.com/FrostByte404/StreamWindows-Plugin src/userplugins/StreamWindows-Plugin
pnpm build
```

Fully quit and reopen Discord to load the native helper. Enable **StreamWindows** under **Settings → Plugins**. This method works without an additional plugin manager.

## Open Stream Manager

Press <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>M</kbd> in Discord outside a text field, or choose **Open Stream Manager** in the plugin settings. Find your version under **Settings → Advanced**.

[![The Streams tab with two shares and a camera across three displays](https://raw.githubusercontent.com/FrostByte404/StreamWindows/main/docs/streams.png)](https://github.com/FrostByte404/StreamWindows/blob/main/docs/manager.md)

- **Streams** opens the shares you watch and other participants’ live cameras. Select a name, then click a monitor to move the popout.
- **Layouts** puts two videos side by side or pins a webcam over a share. You can also [snap a webcam by dragging](https://github.com/FrostByte404/StreamWindows/blob/main/docs/manager.md#snap-a-webcam-to-a-share) or save a custom arrangement.
- **Return all** brings the videos back into the call. StreamWindows never joins a call or starts watching on your behalf.

Web, mobile and Phoenix are unsupported. [Latest release](https://github.com/FrostByte404/StreamWindows/releases/latest) · [Version in this repository](.github/release.json) · [Verified builds](https://github.com/FrostByte404/StreamWindows/blob/main/docs/compatibility.md#what-the-checks-cover)

## Updates and support

If you installed through **UserPlugins**, use that tab to review and apply updates. For an [installer-managed copy](https://github.com/FrostByte404/StreamWindows/blob/main/docs/setup.md#updating-streamwindows), use the new Windows installer. For a direct Vencord clone, quit Discord and run both commands from the same Vencord source folder.

```sh
git -C src/userplugins/StreamWindows-Plugin pull --ff-only
pnpm build
```

Fully restart Discord after updating. If the manager shows the old version or the helper is missing, [check the active build](https://github.com/FrostByte404/StreamWindows/blob/main/docs/setup.md#the-manager-is-missing-or-empty).

<details>
<summary>Where the files come from</summary>

The [sync workflow](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml) checks the latest stable release after publication and hourly as a fallback. It verifies the file list and builds a changed plugin with both clients. Manual runs, pushes and pull requests also test the optional Vencord installer. Only eligible runs on `main` publish the tested files and [version tag](https://github.com/FrostByte404/StreamWindows-Plugin/tags) together.

The [release mapping](.github/release.json) records the source tag, commit and plugin tree. A README edit can move this repository’s `main` beyond that tag. Updating the repository does not update Discord on your computer. Propose plugin changes in the [StreamWindows source folder](https://github.com/FrostByte404/StreamWindows/tree/main/streamWindows).

</details>

[Stream Manager guide](https://github.com/FrostByte404/StreamWindows/blob/main/docs/manager.md) · [Report a problem to StreamWindows](https://github.com/FrostByte404/StreamWindows/issues/new/choose) · [Main project and AI disclosure](https://github.com/FrostByte404/StreamWindows)

<details>
<summary>How AI was used</summary>

The maintainer used ChatGPT and OpenAI Codex during development. Codex wrote substantial portions of the plugin, tests, documentation and distribution automation. Claude Code also reviewed changes in the main project. StreamWindows runs without AI.

</details>

---

[![Sync and client builds](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml/badge.svg?branch=main)](https://github.com/FrostByte404/StreamWindows-Plugin/actions/workflows/sync.yml)
