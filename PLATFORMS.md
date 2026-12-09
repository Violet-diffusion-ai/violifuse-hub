# Platforms: Violifuse Hub (plan) and the shared kit

Rule: every standalone app and operating system needs **Windows and Linux** support, and must not be **NVIDIA-only**, before release 1 or 2. Release 1 is already out for some things.

| | State (read 2026-10-12; only what is marked "run" was run) |
|---|---|
| Windows | **run**: installer, launcher, and SwarmUI, SD.Next, Fooocus, InvokeAI, AUTOMATIC1111 installed and started by the Hub on the main PC (RTX 3060), 2026-12-07 |
| Linux | kit should run; app is plan only; not run |
| AMD / non-NVIDIA GPU | not tested; fit.mjs detects the vendor and never assumes CUDA |

Tick a row only after it ran on a real machine of that class.
