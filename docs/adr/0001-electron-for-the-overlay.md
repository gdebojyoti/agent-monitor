# Electron, not Tauri, for the overlay app

The overlay is built on Electron rather than Tauri, even though Tauri produces a much smaller install. The maintainer works in React and TypeScript and has no Rust toolchain or Rust experience; with Electron the overlay's local server, window management and UI are all TypeScript. For a single-user desktop tool, staying in one familiar language matters more than install size.
