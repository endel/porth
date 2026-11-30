# Pending checks on Windows

Written on 2026-11-28, after gamepads, pointer lock, fullscreen, saved data, cursors and focus went in.
All of it was run on macOS only. The Windows build compiles and links (`--target windows`, cross-built from macOS) and has not been run.
Delete an item once it has been checked, and this file once it is empty.

The pages are in `examples/checks/`. Build each with `porth build examples/checks/<page>.js --target windows -o out`.
The commands are PowerShell; each prints to the terminal it was started from (check 0). PowerShell does not wait for a windowed program: end a command with `| Out-Host` where what follows needs it to have exited.

Ordered by how likely it is to be wrong.

## 0. No console window, the icon, and output in the terminal

Added on 2026-11-29 and only linked: the executable's header says GUI subsystem and holds the icon's seven sizes.

- Double-clicking `gamepad.exe` in Explorer opens the game alone, no console window.
- Built with `--icon icon.png`, the file in Explorer, the window's title bar and the taskbar show the icon, sharp at each size (the small ones are PNG inside the `.ico`).
- `.\gamepad.exe` in PowerShell and in `cmd` prints its lines to that terminal (`attach_console` in `platform/win32/porth_win32.c`). So does `porth run`.
- `.\gamepad.exe > out.txt 2>&1` puts them in the file, and nothing in the terminal.
- A page's `console.log` shows up as well as `PORTH_DEBUG` output: they may take different routes to the terminal.

## 1. Saved data

Each save writes `localStorage.json.partial` and renames it over the old file (`porth_write_file` in `platform/porth.c`).
That SDL's rename replaces an existing file on Windows was assumed, not checked: if it does not, the first save works and every later one prints `porth: could not write ...`.

```powershell
$env:PORTH_HIDDEN=1; $env:PORTH_DUMP="o.ppm"; $env:PORTH_DUMP_AT=12
.\out\store.exe   # four times
```

Expected, as on macOS:

```
run 1 keys 0 null null
run 2 keys 3 {"a":[1,2],"t":"üñí\n"} null
run 3 keys 3 {"a":[1,2],"t":"üñí\n"} null
run 1 keys 2 {"a":[1,2],"t":"üñí\n"} null
```

Also:

- The file is `%APPDATA%\store\localStorage.json`, with no `.partial` left beside it. Delete the directory afterwards.
- With `$env:PORTH_DATA="somewhere"` it is `somewhere\localStorage.json` instead (the path is joined with `/`).
- A build run on Windows itself, not cross-built: `-DPORTH_NAME="<name>"` in `build.zig` has to survive the quoting, or `porth.c` does not compile.
- The non-ASCII key and value come back intact (the console may not show them right; the file is UTF-8).

## 2. What starting the gamepad subsystem costs

`SDL_INIT_GAMEPAD` now starts with every program, before its window opens. It is unmeasured anywhere, and Windows is where device enumeration is most likely to take visible time.

Compare `first frame after ...ms` under `$env:PORTH_DEBUG=1` between `examples/triangle` built from this tree and from the commit before this work, a few runs each, with and without a controller plugged in.
If it costs more than a few milliseconds, start the subsystem on the first `navigator.getGamepads()` call or `gamepadconnected` listener instead (`init()` in `platform/porth.c`).

## 3. Fullscreen

macOS takes about a second to switch and sets the window's fullscreen flag when it is done. Windows may set it at once, and draws through ANGLE on D3D11.
Needs a visible window: a hidden one never went fullscreen on macOS.

```powershell
Remove-Item Env:PORTH_HIDDEN
$env:PORTH_DUMP="o.ppm"; $env:PORTH_DUMP_AT=1200
$env:PORTH_INPUT="5 move 100 100; 8 press 0; 9 release 0; 500 press 0; 501 release 0; 800 down F11; 801 up F11; 1000 down F11"
.\out\full.exe
```

Expected, with the display's size in place of 1920x1080:

```
fullscreen true CANVAS 1920 1080
resize 1920 1080
resolved at 1920
fullscreen false null 1280 800
resize 1280 800
key F11
fullscreen false HTML 1920 1080
resize 1920 1080
key F11
fullscreen false null 1280 800
resize 1280 800
```

`fullscreenchange` comes before `resize` each time, once each. The counts in `PORTH_INPUT` are loop counts: on a 60 Hz display the run takes 20 seconds.

By hand, without `PORTH_DUMP` and `PORTH_INPUT`:

- The canvas redraws at the new size after each switch (dark red, edge to edge).
- Alt-tab out of fullscreen and back: the window comes back drawing.

## 4. Pointer lock

`movementX`/`movementY` are SDL's relative motion divided by the display scale, and on Windows that motion comes from raw input.

```powershell
$env:PORTH_HIDDEN=1; $env:PORTH_DUMP="o.ppm"; $env:PORTH_DUMP_AT=60
$env:PORTH_INPUT="5 move 100 100; 6 move 110 104; 8 press 0; 9 release 0; 12 rel 5 -3; 14 down A; 15 down Escape; 16 up Escape; 18 move 120 100; 20 down Escape"
.\out\lock.exe
```

Expected:

```
move 100 100 100 100
move 110 104 10 4
lock true
move 110 104 5 -3
key KeyA
lock false
move 120 100 10 -4
key Escape
```

The scripted run proves the events, not the pointer. By hand, in a visible window, on a display scaled to something other than 100%:

- Click: the pointer disappears and cannot leave the window.
- Moving the mouse a known distance reports plausible `movementX` (not doubled or halved by the scale), and `clientX`/`clientY` stay put.
- Escape brings the pointer back, and so does alt-tab (`lock false` both times).

Neither was seen on macOS either: only the events were.

## 5. Focus when the game opens

The page counts as focused until the window gains focus and then loses it, and SDL drops gamepad input while the window has none.
So if the terminal the game was started from keeps the focus, a pad may look dead until the window is clicked.

```powershell
$env:PORTH_HIDDEN=1; $env:PORTH_DUMP="o.ppm"; $env:PORTH_DUMP_AT=60
$env:PORTH_INPUT="5 move 10 10; 8 press 0; 9 release 0; 20 blur; 30 focus"
.\out\focus.exe
```

Expected on a first run (the second prints `start true yes saved-on-unload null`):

```
start true null null null
lock true
blur false
lock false
focus true
pagehide
```

By hand, in a visible window with `$env:PORTH_DEBUG=1`:

- Which window has the focus right after launch, and whether `window lost focus` / `window focused` follow alt-tab.
- With a controller plugged in, whether `pad.exe` reports it before the window is clicked.
- Closing the window prints `pagehide`.

## 6. A real controller

No real pad was tried on any platform: the runs used the one `PORTH_INPUT` makes up.

```powershell
$env:PORTH_HIDDEN=1; $env:PORTH_DUMP="o.ppm"; $env:PORTH_DUMP_AT=60
$env:PORTH_INPUT="10 pad 0 1; 20 pad 0 0; 22 pad 7 0.5; 25 stick 1 -0.5"
.\out\pad.exe
```

Expected: `Mozilla/5.0 (Win32) porth Win32 0`, a `connected 0 Scripted gamepad ...` line, then a line per change: button 0 at `1.00!`, back to 0, button 7 at `0.50!`, axis 1 at `-0.50`, and `rumble complete`.

Then by hand with an Xbox or DualSense pad, in a visible window and without `PORTH_INPUT`:

- Every button lands on its standard-mapping index (A/Cross 0, B/Circle 1, X/Square 2, Y/Triangle 3, shoulders 4 and 5, triggers 6 and 7 as 0 to 1, back 8, start 9, stick presses 10 and 11, d-pad 12 to 15, guide 16), and sticks on axes 0 to 3 with up as -1.
- The rumble at frame 40 is felt.
- Unplugging and replugging fires `gamepaddisconnected` then `gamepadconnected` (the page only logs the second).
- The `id` reads `<name> (STANDARD GAMEPAD Vendor: xxxx Product: xxxx)`. Browsers on Windows name XInput pads differently, which matters only to code that picks button glyphs from it.

## 7. Cursor shapes

Low risk. `cursor.exe` under `$env:PORTH_DEBUG=1` prints the keyword it asked for (`pointer`, `crosshair`, `none`, `auto`, `made-up`, `grab`, `text`), half a second in all.
The shapes themselves were not looked at on macOS either. For a look, set `canvas.style.cursor` from a key handler in a page of your own and try `pointer`, `text`, `none` and `ew-resize`.

## 8. WebTransport

Added on 2026-11-30. The QUIC client is quic-zig's, on libxev: IOCP on Windows, where it has never run under porth. The build links (`mswsock` went in for it).
Any page that opens a session will do, against a server of your own: `await new WebTransport(url).ready`, then a stream written and read back.

- The session becomes ready, and the echo arrives.
- `close()` returns the program to idle: nothing keeps polling, and the server sees the close code.

## Not needed

The same on every platform, so macOS covered them: the page's `navigator` (it used to be porffor's, with only `userAgent`), a refused lock or fullscreen request reporting through its error event instead of rejecting, and the `PORTH_INPUT` verbs' parsing.
