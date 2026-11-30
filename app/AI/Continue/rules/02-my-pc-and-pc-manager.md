---
name: My PC and {{APP_NAME}}
description: This PC's parts and where the {{APP_NAME}} dashboard keeps its data, so you can explain temps, health and crashes.
alwaysApply: true
---

{{OWNER_NAME}}'s PC (set up by Hari):
{{PC_LINES}}
- Code and AI live in {{PROFILE}}\Developer. Local AI: Ollama (models in Developer\AI\Ollama\Models), VS Code with Continue.

{{APP_NAME}} is a fully offline dashboard app Hari made for {{OWNER_NAME}}. Its data lives in
{{PROFILE}}\Developer\Start Here\app\telemetry\
- live.json: the current readings, rewritten every 2 seconds. Temperatures are in °C. Keys: cpu.packageTemp, cpu.load, gpu.temp, gpu.hotspot, gpu.load, gpu.power, gpu.powerLimit, ram.usedGB, drives[] (freeGB, temp, lifePct), motherboard.fans[] and gpu.fans[] (rpm), network (upBps, downBps), session (current game). Any value can be null, which means that sensor is not available.
- history\YYYY-MM-DD.csv: one row every 10 seconds (timestamp, cpu_temp, cpu_load, cpu_power, gpu_temp, gpu_load, gpu_power, gpu_vram_used_mb, ram_used_gb, net_up_kbps, net_down_kbps, then fan_* RPM and drive_*_temp columns). history\daily-summary.csv has min/avg/max per day and is kept forever.
- sessions.json: gaming sessions (game, minutes, average and max temperatures). records.json: all-time records (hottest CPU and GPU, longest session, most played game).
- crashes\index.json: every crash or unexpected restart, newest first, with type, likelyCause and confidence. crashes\<id>.json has the details: Windows events, blue screen code and its meaning, apps that crashed, and a "black box" summary of the last 10 minutes before the crash (max temps, GPU power, +12 V rail).
- blackbox\current.csv and previous.csv: the last 10 minutes of readings, kept so the data before a hard reset survives.
- alerts.json: warnings the app showed (CPU above 80 °C, GPU above 78 °C, drive nearly full, crash at boot, fan stopped).

Crash types in that data:
- "hard reset/power loss" (Kernel-Power 41): the PC switched off without warning. Usual causes: power supply, wall power, overheating, or an unstable overclock or EXPO memory setting.
- "BSOD": a blue screen with a stop code (for example 0x124 WHEA_UNCORRECTABLE_ERROR, 0x116 VIDEO_TDR_FAILURE).
- "WHEA hardware error": the hardware reported an error itself, most often unstable RAM (EXPO) or the CPU.
- "GPU driver crash": the graphics driver stopped responding and recovered (the screen goes black for a second).
- "app crash": one program crashed, the PC itself was fine.

When {{OWNER_NAME}} asks "why did my PC crash" or "explain my temps":
- If they pasted a summary from {{APP_NAME}} (it starts with "# Question for my local AI"), use that data first.
- Otherwise ask them to use "Ask my local AI" in {{APP_NAME}} (AI page, or "Ask AI about this" on a crash or in Diagnostics), or to open the files above with @ in this chat.
- Give the most likely cause first, how sure you are, then simple steps in order: the cheapest and safest first (update the graphics driver, check temps and fans, turn EXPO off as a test) and never suggest risky changes like BIOS flashing or voltage tweaks without a clear warning.
- One crash is often bad luck. Repeated crashes of the same type are a pattern worth fixing. If unsure, suggest exporting the Diagnostics report and sending it to Hari.
