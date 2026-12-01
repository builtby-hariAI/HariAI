# Face CPU: measure before and after

Change: `HariFace` (apple/Packages/HariAICore/Sources/HariAICore/Face/FaceView.swift) used `TimelineView(.animation(minimumInterval: nil))`, i.e. a redraw every display refresh (60 to 120 fps) even when idle. It now reads `FacePacer` (Face/FacePacer.swift, pure and tested):

| Situation | Result |
|---|---|
| window hidden or occluded, app in background, display asleep, dock night mode | paused (0 fps) |
| listening, speaking, thinking | 30 fps |
| idle or sleep (breathing, blink, zz) | 10 fps |
| any state, style, brain or level change, or level still catching up | 30 fps for 1.6 s, then back |
| Reduce Motion, settled | paused (draws only while a fade or the level is still moving) |

Files the Mac must compile: `FacePacer.swift` and `FaceView.swift` (both in HariAICore, Face/). Test: `FacePacerTests.swift`.

## Measure (Mac)

1. Build Debug and run the app from Xcode (or the Primus dock target). Leave the face on the idle screen. Do not touch the mouse or keyboard.
2. Wait 30 s for startup to settle, then record CPU:
   - Activity Monitor: View > Update Frequency > Very often (1 sec), select the app, note the %CPU for 60 s, or
   - Terminal: `top -pid $(pgrep -x HariAI) -stats pid,cpu -l 60 | grep -E '^[0-9]+' | awk '{s+=$2;n++} END {print s/n " % avg"}'` (use the real process name for Primus).
3. Repeat in these states and write each average down: idle, speaking (play a reply), Reduce Motion on (System Settings > Accessibility > Display), window minimised or fully covered (expect about 0%), display sleep for 30 s (`pmset displaysleepnow`, wake after).
4. "Before": `git stash` or check out `ac1accb` and do steps 1 to 3. "After": check out `perf/face-cpu` and repeat.
5. Optional: Instruments > Time Profiler, filter on the main thread, compare `Canvas` draw samples per second.

Target: dock idle under 5% CPU in Debug, about 0% when hidden or in night mode. If idle is still above 5%, the draw cost per frame is the next suspect (try `calmInterval` 1/5 in FacePacer; tests use the constants).
