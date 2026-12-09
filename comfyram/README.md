# ComfyRAM Manager inside Violifuse Hub

Copied from the `comfyram-manager` repository (our own app, MIT). `index.html`, `renderer.js`, `style.css`, `assets/` and `scripts/` are its files.
Deliberate differences: `bridge.js` plus one script line in `index.html`; its main process lives in `app/comfyram.js`, where watching, Auto-Guardian and Ctrl+Alt+F start the first time the Memory screen is opened instead of at app start.
