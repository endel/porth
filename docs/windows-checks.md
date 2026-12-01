# Pending checks on Windows

Written on 2026-11-28, after gamepads, pointer lock, fullscreen, saved data, cursors and focus went in.
What a script can drive was run on Windows on 2026-11-30 and 2026-12-01 and matched. What is left needs eyes, a hand on a mouse or a controller, or a Mac.
Delete an item once it has been checked, and this file once it is empty.

The pages are in `examples/checks/`. Build each with `porth build examples/checks/<page>.js --target windows -o out`.
The commands are PowerShell; each prints to the terminal it was started from. PowerShell does not wait for a windowed program: end a command with `| Out-Host` where what follows needs it to have exited.
To keep the output in a file, use `| Out-File out.txt` or `cmd /c ".\pad.exe > out.txt 2>&1"`: PowerShell's own `>` leaves the file empty for any windowed program, porth's or not.

Ordered by how likely it is to be wrong.

## 0. The icon's sizes, from a macOS build

Checked on 2026-11-30 with a build made on Windows: no console window, output in the terminal, and the icon on the file and the window.
A build made on Windows holds the icon's one size, which Windows scales down. Only a build made on macOS holds seven, and that one has not been looked at:

- Built on macOS with `--icon icon.png`, the file in Explorer, the window's title bar and the taskbar show the icon, sharp at each size (the small ones are PNG inside the `.ico`).

## 3. Fullscreen

The scripted run matched on 2026-12-01, on a display scaled to 125%: `fullscreenchange` before `resize` each time, once each.
By hand, in a visible window:

- The canvas redraws at the new size after each switch (dark red, edge to edge).
- Alt-tab out of fullscreen and back: the window comes back drawing.

## 4. Pointer lock

`movementX`/`movementY` are SDL's relative motion divided by the display scale, and on Windows that motion comes from raw input.
The scripted run matched on 2026-12-01: it proves the events, not the pointer. By hand, in a visible window, on a display scaled to something other than 100%:

- Click: the pointer disappears and cannot leave the window.
- Moving the mouse a known distance reports plausible `movementX` (not doubled or halved by the scale), and `clientX`/`clientY` stay put.
- Escape brings the pointer back, and so does alt-tab (`lock false` both times).

Neither was seen on macOS either: only the events were.

## 5. Focus when the game opens

The page counts as focused until the window gains focus and then loses it, and SDL drops gamepad input while the window has none.
So if the terminal the game was started from keeps the focus, a pad may look dead until the window is clicked.
The scripted run matched on 2026-12-01, first and second. By hand, in a visible window with `$env:PORTH_DEBUG=1`:

- Which window has the focus right after launch, and whether `window lost focus` / `window focused` follow alt-tab.
- With a controller plugged in, whether `pad.exe` reports it before the window is clicked.
- Closing the window prints `pagehide`.

## 6. A real controller

No real pad's buttons were tried on any platform. The scripted run matched on 2026-12-01, and with an Xbox pad plugged in it also printed `connected 0 Xbox One Controller (STANDARD GAMEPAD Vendor: 045e Product: 02ff) standard`: the real pad takes slot 0 and the scripted one slot 1, whose changes `pad.js` does not print.

By hand with an Xbox or DualSense pad, in a visible window and without `PORTH_INPUT`:

- Every button lands on its standard-mapping index (A/Cross 0, B/Circle 1, X/Square 2, Y/Triangle 3, shoulders 4 and 5, triggers 6 and 7 as 0 to 1, back 8, start 9, stick presses 10 and 11, d-pad 12 to 15, guide 16), and sticks on axes 0 to 3 with up as -1.
- The rumble at frame 40 is felt.
- Unplugging and replugging fires `gamepaddisconnected` then `gamepadconnected` (the page only logs the second).
- The `id` reads `<name> (STANDARD GAMEPAD Vendor: xxxx Product: xxxx)`. Browsers on Windows name XInput pads differently, which matters only to code that picks button glyphs from it.

## 7. Cursor shapes

Low risk. `cursor.exe` asked for each keyword in turn on 2026-12-01; the shapes themselves were not looked at, on macOS either.
For a look, set `canvas.style.cursor` from a key handler in a page of your own and try `pointer`, `text`, `none` and `ew-resize`.

## 8. WebTransport

Added on 2026-11-30. The QUIC client is quic-zig's, on libxev: IOCP on Windows.
The web-platform-tests cover sessions, streams, datagrams and close codes, and pass on Windows as on macOS (`npm run test:wpt`, in CI and by hand on 2026-12-01). Left to look at:

- `close()` returns the program to idle: nothing keeps polling.

## Not needed

The same on every platform, so macOS covered them: the page's `navigator` (it used to be porffor's, with only `userAgent`), a refused lock or fullscreen request reporting through its error event instead of rejecting, and the `PORTH_INPUT` verbs' parsing.
