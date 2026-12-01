# Changelog

All notable changes to HariAI. Versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed
- The window has no Windows title bar or dark frame any more. The top of the window is the app itself, with its own Minimize, Maximize and Close buttons. Dragging, double-click to maximize, snapping and resizing work as before, and the window opens in the right colour for light or dark (no flash).
- A calmer, cleaner look: cards without borders on soft shadows, hairline separators, rounder corners, quieter buttons, thin scrollbars that only show while you scroll or point at them, and gentle motion that stops when the system asks.
- A welcome screen the first time HariAI opens: "Welcome. This was made for you." One button, shown once.
- HariAI has its own app icon (window, taskbar, tray, installer and HariAI.exe).
- The public installer no longer offers "Hari's setup" or "Use Hari's style"; those stay in Hari's own build.
- New look (Hari Signature v1) across the app: one shared theme file and one component set, Inter bundled, darker control borders so inputs and switches are easier to see, gentle motion that stops when the system asks.
- Chat opens on a home screen: a big face, a greeting with your name (or just "Good evening" if you have not given one), four things to try, and one bar with Hold to talk, the text box and Send. Voice stays hold-to-talk only.
- The model picker and Wake / Sleep are one chip in the top bar ("This PC - Awake").
- Settings is paged: Your assistant (Assistant, Brain, Voice, Memory, Devices) and This app (Appearance, Privacy, Updates, Advanced, About). Tone is three cards.
- The setup wizard starts with two big option cards and a "Skip for now" button.
- "Actions" is now "Activity" and "Nearby share" is now "Nearby".
- Deleting a model asks in a dialog instead of a system box.

## [1.0.0] - 2026-12-01

First stable release. Includes everything from the betas, plus:

### Changed
- The optional online brain is now called the "AI brain" everywhere you can see it (Settings, Chat, setup, guides). Your existing settings keep working; nothing needs to be re-entered.
- Two installers are built from one codebase: `HariAI-Setup-1.0.0.exe` (public build; this PC is the hub, local model) and a private build with a different default setup preset. The setup wizard can change the preset either way.
