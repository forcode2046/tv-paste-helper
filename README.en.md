# TV Paste Helper

[中文文档](README.md) | **English**

A browser extension for Android TV / TV boxes (Lemur Browser and other Chromium-based TV browsers). It makes copy & paste work on a TV with a wireless mouse, and adds page scrolling, zoom, and eye-care controls.

> Developed and tested on Chromium 110 (Lemur Browser 2.6.x). Also works in desktop Chrome/Edge via Developer Mode.

## Why this exists

Using a TV box with a wireless mouse in a browser is painful:

- **Right-click is mapped to the Android TV "Back" button** — the web page never receives a right-click event, so no context menu appears.
- Long-pressing the left button does not bring up the text selection menu.
- TV input methods (e.g. Sogou TV) have no clipboard/paste button.

There is no paste entry point in the system, browser, or keyboard layers. This extension solves it **at the web page level**: it injects a floating button and a text-selection menu that directly read/write the clipboard.

## Features

| Feature | Description |
|---|---|
| Paste / Select All / Copy / Cut | Floating menu appears when text is selected; panel buttons always available |
| Top / Bottom | Jump to page top or bottom |
| Page Up / Page Down | Scrolls **80% of viewport height** (20% overlap keeps reading continuity) |
| Lock Scroll | After locking, **any left-click scrolls the page** (no need to aim at buttons); **double-click middle button to unlock** |
| Page Zoom | 30% ~ 600%, -20% / +30% steps, click the percentage to reset to 100% |
| Brightness | 0.1 ~ 1.3 |
| Contrast | 0.6 ~ 1.6 |
| Night Mode | Full-page inverted colors, images keep original colors |
| Disable Here | Panel button "🚫 Disable Here" hides the widget on this site; a tiny dot at top-right restores it (remembered per hostname) |

All display settings are saved and synced across pages.

## Screenshots

| Control panel | Lock-scroll hint | In use |
|---|---|---|
| <img src="docs/screenshots/panel.jpg" width="260"> | <img src="docs/screenshots/lock-hint.jpg" width="260"> | <img src="docs/screenshots/in-use.jpg" width="260"> |

## Installation

### Android TV / TV box (Lemur Browser etc.)

1. Download the package (ZIP or CRX).
2. Open `chrome://extensions` → click **Load CRX/ZIP** → choose the file.
3. **After installation, click the enable toggle on the right side of the extension and confirm the dialog** — Lemur may disable it with "requires more permissions" until confirmed.
4. Refresh the web page. A green floating button appears on the right.

### Desktop Chrome / Edge

1. Unzip the package.
2. Open `chrome://extensions` → enable **Developer mode**.
3. Click **Load unpacked** → select the unzipped folder.

> Self-signed CRX files are rejected by desktop Chrome (`CRX_REQUIRED_PROOF_MISSING`). Use "Load unpacked" instead.

## Usage

- **Select text** → floating menu appears (📋 Copy / ✂️ Cut / 📥 Paste).
- **Green floating button** → open the control panel (draggable, position remembered).
- **Middle mouse button** → toggles the panel normally; while scroll-locked, **double-click middle button to unlock**.
- **Click outside the panel** → collapse it.

## Download

- **Repository**: https://github.com/forcode2046/tv-paste-helper
- **Release**: https://github.com/forcode2046/tv-paste-helper/releases/tag/v2.2.0
- **English package**: [`dist/TVPasteHelper-2.3.0-en.zip`](dist/TVPasteHelper-2.2.0-en.zip)
- **Chinese package**: [`dist/TVPasteHelper-2.3.0.zip`](dist/TVPasteHelper-2.2.0.zip)

## Compatibility

- Chromium 110+ (tested on Lemur Browser 2.6.1)
- Desktop Chrome / Edge (MV3, Developer Mode)
- Android Chromium-based browsers in general

## Notes

- No data is collected or uploaded; everything runs locally in the page.
- Clipboard access relies on the `clipboardRead` / `clipboardWrite` permissions.
- Night mode uses full-page color inversion; images inside iframes may not be perfectly restored.

## License

MIT
