//! Links the C units porffor emitted for a program with porth's platform layer.
//! Driven by bin/porth.js, which passes the units and target.

const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const os = target.result.os.tag;

    const name = b.option([]const u8, "name", "Name of the executable") orelse "app";
    const units = b.option([]const u8, "units", "Directory of the C units porffor emitted") orelse
        fatal("-Dunits is required: run this build through bin/porth.js");
    // a file, not the names: a large program's would not fit in a Windows command line
    const unit_list = b.option([]const u8, "unit-list", "File naming the .c files in the units directory, one per line") orelse
        fatal("-Dunit-list is required: run this build through bin/porth.js");
    const unit_files = std.Io.Dir.cwd().readFileAlloc(b.graph.io, unit_list, b.allocator, .unlimited) catch
        fatal("could not read the file -Dunit-list names");
    const root = b.option([]const u8, "root", "Absolute path of the porth checkout") orelse
        fatal("-Droot is required: run this build through bin/porth.js");
    const release = b.option(bool, "release", "Optimize the program for speed (slower build)") orelse false;
    const symbols = b.option(bool, "symbols", "Keep symbols in an optimized build, for debuggers") orelse false;
    const stubs = b.option([]const u8, "stubs", "C file trapping symbols of libraries that are not linked");
    const angle = b.option([]const u8, "angle", "Directory holding the ANGLE libraries to ship beside the executable");
    const unit_objects = b.option([]const u8, "unit-objects", "Directory of prebuilt objects for the units, instead of compiling them");
    const sdk = b.option([]const u8, "sdk", "Apple SDK to compile against (iOS)");
    const main_unit = b.option([]const u8, "main-unit", "The unit defining main, renamed where the platform owns it (iOS)");
    const wasm = b.option(bool, "wasm", "Link wasmz, the interpreter behind the page's WebAssembly") orelse false;
    const aot = b.option([]const u8, "aot", "Directory of the page's WebAssembly modules compiled to C by wasm2c (files.txt lists them)");
    const wabt = b.option([]const u8, "wabt", "Directory of a wabt release: wasm2c's runtime, for -Daot");
    const resources = b.option([]const u8, "resources", "Resource script compiled into a Windows executable: its icon");
    const dawn = b.option([]const u8, "dawn", "Directory of a Dawn build (include/, lib/libwebgpu_dawn.a): links WebGPU");
    const openxr = b.option([]const u8, "openxr", "Directory of Khronos's OpenXR-SDK (include/, src/loader): links WebXR");
    const pgo = b.option([]const u8, "pgo", "A sample profile (PORTH_PROFILE_SAMPLES) the program's units are compiled with: clang's -fprofile-sample-use");
    const pgo_gen = b.option([]const u8, "pgo-gen", "Instrument the program's units (clang's -fprofile-generate) and link this profile runtime (libclang_rt.profile of zig's LLVM version): a run writes LLVM_PROFILE_FILE");
    const pgo_use = b.option([]const u8, "pgo-use", "An instrumentation profile (llvm-profdata merge of a -Dpgo-gen build's runs) the program's units are compiled with: clang's -fprofile-use");
    const lto = b.option(std.zig.LtoMode, "lto", "Link-time optimization: thin or full (porffor's builtins inlined into the program's units)");

    // iOS is compiled here and linked by Apple's toolchain, which knows its SDK and signing
    const ios = os == .ios;
    if (ios and (sdk == null or main_unit == null)) fatal("iOS builds need -Dsdk and -Dmain-unit");

    // release-mode module so zig adds no sanitizers: generated code leans on wrapping arithmetic
    const mod = b.createModule(.{
        .target = target,
        .optimize = .fast,
        .link_libc = if (ios) null else true,
        .link_libcpp = if (ios) null else true,
        .sanitize_c = .off,
        .strip = release and !symbols,
    });
    const artifact = if (ios)
        b.addLibrary(.{ .linkage = .static, .name = name, .root_module = mod })
    else
        b.addExecutable(.{ .name = name, .root_module = mod });
    if (!ios) {
        // generated recursion is deep
        artifact.stack_size = 0x4000000;
        artifact.link_gc_sections = true;
    }

    var c_flags: std.ArrayList([]const u8) = .empty;
    if (os == .windows) {
        // porffor's runtime is posix: this header stands in for what mingw lacks
        c_flags.appendSlice(b.allocator, &.{ "-include", b.pathJoin(&.{ root, "platform/win32/porth_win32.h" }) }) catch @panic("OOM");
        mod.addIncludePath(b.path("platform/win32"));
        mod.addCSourceFiles(.{ .root = b.path("platform/win32"), .files = &.{ "porth_win32.c", "porth_profile.c" }, .flags = &.{"-O2"} });
        mod.linkSystemLibrary("advapi32", .{});
        mod.linkSystemLibrary("ws2_32", .{});
        // AcceptEx, which the QUIC client's event loop (libxev) names
        mod.linkSystemLibrary("mswsock", .{});
        // the certificate store and random source quic-zig's TLS reads
        mod.linkSystemLibrary("crypt32", .{});
        mod.linkSystemLibrary("bcrypt", .{});
        // a game, not a console program: no console window opens with it (porth_win32.c writes to the terminal it was started from)
        artifact.subsystem = .windows;
        if (resources) |file| mod.addWin32ResourceFile(.{ .file = .{ .cwd_relative = file } });
    }
    if (os != .windows) {
        // the runtime's heap arena must start on a 4GB boundary: see platform/porth_mem.c
        c_flags.appendSlice(b.allocator, &.{"-Dmmap=porth_mmap"}) catch @panic("OOM");
    }
    if (ios) {
        mod.addSystemIncludePath(.{ .cwd_relative = b.pathJoin(&.{ sdk.?, "usr/include" }) });
        mod.addIncludePath(b.path("platform/ios"));
    }
    if (symbols and os != .windows) {
        // throws go through porth_longjmp, and every call keeps its frame, so PORTH_TRACE_THROWS can name the chain
        c_flags.appendSlice(b.allocator, &.{ "-D_longjmp=porth_longjmp", "-fno-omit-frame-pointer", "-fno-optimize-sibling-calls" }) catch @panic("OOM");
        mod.addCSourceFile(.{ .file = b.path("platform/porth_debug.c"), .flags = &.{"-O1"} });
    }
    c_flags.appendSlice(b.allocator, &.{
        if (release) "-O3" else "-O1",
        "-w",
        // unused node runtime code (tls, crypto, uv) must be strippable: its libraries are not linked
        "-ffunction-sections",
        "-fdata-sections",
        // js arithmetic rounds every op, no fused multiply-add
        "-ffp-contract=off",
        // nothing reads errno after a math call: without it sqrt is an instruction, not a call into the C library
        "-fno-math-errno",
    }) catch @panic("OOM");
    // zig keeps a frame pointer in every function (-fno-omit-frame-pointer), clang's own default at -O leaves it out:
    // a register more and three instructions fewer a call. Nothing here walks frames by it (the collector scans the
    // stack whole, a throw is a plain jump, the Windows profile reads unwind tables). birds: 3.7% fewer instructions
    // and 2% fewer cycles a frame. Not where PORTH_TRACE_THROWS names a throw's chain by them (above)
    if (release and !(symbols and os != .windows)) c_flags.append(b.allocator, "-fomit-frame-pointer") catch @panic("OOM");
    // a Mac program exports every symbol not hidden, and dyld then has a weak definition to check for each inline C++
    // function: nothing outside the program calls into it. Every C and C++ unit takes it
    const hidden: []const []const u8 = if (os == .macos) &.{"-fvisibility=hidden"} else &.{};
    c_flags.appendSlice(b.allocator, hidden) catch @panic("OOM");
    // the program's units only: the C library built as bitcode loses symbols the link then asks for
    // samples are matched to code by line: the units carry line tables (stripped from a release program at its link)
    if (pgo) |file| c_flags.appendSlice(b.allocator, &.{ b.fmt("-fprofile-sample-use={s}", .{file}), "-gline-tables-only" }) catch @panic("OOM");
    // counted, not sampled: every branch and call of the units. zig ships no profile runtime, so the build is given
    // one; names stay uncompressed, for an llvm-profdata built without zlib
    // with a profile given as well, a second round: counted after the first profile's inlining (context-sensitive),
    // its counts merged with the first's (llvm-profdata merge first.profdata second.profraw) for the final build
    if (pgo_gen) |runtime| {
        c_flags.appendSlice(b.allocator, &.{ if (pgo_use != null) "-fcs-profile-generate" else "-fprofile-generate", "-mllvm", "-enable-name-compression=false" }) catch @panic("OOM");
        // "zig": the runtime from platform/profile, compiled here (the other platforms' files are empty off their own)
        // Without InstrProfilingVersionVar.c: linked as an object, not from an archive, its weak version would win over
        // the units' own and the profile lose its IR-level flag, which -fprofile-use then misreads
        if (std.mem.eql(u8, runtime, "zig")) {
            mod.addIncludePath(b.path("platform/profile"));
            mod.addCSourceFiles(.{ .root = b.path("platform/profile"), .files = &.{ "InstrProfiling.c", "InstrProfilingBuffer.c", "InstrProfilingFile.c", "InstrProfilingInternal.c", "InstrProfilingMerge.c", "InstrProfilingMergeFile.c", "InstrProfilingNameVar.c", "InstrProfilingPlatformDarwin.c", "InstrProfilingPlatformLinux.c", "InstrProfilingPlatformWindows.c", "InstrProfilingUtil.c", "InstrProfilingValue.c", "InstrProfilingWriter.c", "WindowsMMap.c", "porth_profile_runtime.c" }, .flags = &.{ "-O2", "-fno-sanitize=all", "-DCOMPILER_RT_HAS_ATOMICS=1", "-DCOMPILER_RT_HAS_FCNTL_LCK=1", "-DCOMPILER_RT_HAS_UNAME=1", "-Wno-everything" } });
        } else mod.addObjectFile(.{ .cwd_relative = runtime });
    }
    if (pgo_use) |file| c_flags.appendSlice(b.allocator, &.{ b.fmt("-fprofile-use={s}", .{file}), "-Wno-profile-instr-unprofiled", "-Wno-profile-instr-out-of-date" }) catch @panic("OOM");
    // With counts LLVM knows which blocks of a function never run: moved out into functions of their own
    // (hot/cold splitting), what does run lies closer together. birds' Bird.write is 655 KB of code, a frame's
    // instructions come from 2.2 MB of it all: 2% fewer cycles a frame (12 runs against 9). Needs porffor from
    // 83a4ca9c on, which keeps a function with a try in it whole (the pass has no check for a setjmp it moves).
    // Not under ThinLTO, where the pass would run at the link and this flag does not reach it
    if (pgo_use != null) c_flags.appendSlice(b.allocator, &.{ "-mllvm", "-hot-cold-split" }) catch @panic("OOM");
    if (lto) |mode| if (mode != .none) c_flags.append(b.allocator, if (mode == .thin) "-flto=thin" else "-flto") catch @panic("OOM");
    // No unwind tables, except where a profile walks stacks by them: PORTH_PROFILE on Windows reads each frame's
    // caller from its function's entry in .pdata, and a function without one sends the walk astray
    // -Dunwind=false keeps a symbols build's code the plain build's, to name where that one faults
    if (b.option(bool, "unwind", "Unwind tables (default: with symbols on Windows)") orelse (symbols and os == .windows)) {
        c_flags.appendSlice(b.allocator, &.{"-fasynchronous-unwind-tables"}) catch @panic("OOM");
    } else {
        c_flags.appendSlice(b.allocator, &.{ "-fno-unwind-tables", "-fno-asynchronous-unwind-tables" }) catch @panic("OOM");
    }
    // last, so they can take back any of the above: a compiler switch tried on the units without a change here
    if (b.option([]const u8, "cflags", "Further compiler flags for the program's units, separated by spaces")) |more| {
        var it = std.mem.tokenizeScalar(u8, more, ' ');
        while (it.next()) |flag| c_flags.append(b.allocator, flag) catch @panic("OOM");
    }

    var files: std.ArrayList([]const u8) = .empty;
    var it = std.mem.tokenizeScalar(u8, unit_files, '\n');
    while (it.next()) |file| {
        if (ios and std.mem.eql(u8, file, main_unit.?)) continue;
        files.append(b.allocator, file) catch @panic("OOM");
    }
    if (unit_objects) |dir| {
        // units compiled elsewhere (another C compiler, for comparison): link their objects as they are
        for (files.items) |file| {
            const object = b.fmt("{s}/{s}.o", .{ dir, file[0 .. file.len - 2] });
            mod.addObjectFile(.{ .cwd_relative = object });
        }
    } else mod.addCSourceFiles(.{ .root = .{ .cwd_relative = units }, .files = files.items, .flags = c_flags.items });
    if (ios) {
        var main_flags = c_flags.clone(b.allocator) catch @panic("OOM");
        main_flags.append(b.allocator, "-Dmain=porf_main") catch @panic("OOM");
        mod.addCSourceFile(.{ .file = .{ .cwd_relative = b.pathJoin(&.{ units, main_unit.? }) }, .flags = main_flags.items });
    }
    mod.addIncludePath(.{ .cwd_relative = units });
    // WebAssembly compiled ahead of time (bin/porth.js, runtime/wasm-aot.js): the modules' C and wasm2c's runtime, its
    // memory checked by bounds (no guard pages to reserve, no signal handlers), the call depth counted. The runtime's
    // memory functions are porth_aot.c's: a memory is an ArrayBuffer of porffor's, which the page reads in place
    if (aot) |dir| {
        const rt = b.pathJoin(&.{ wabt orelse fatal("-Daot needs -Dwabt"), "share/wabt/wasm2c" });
        const aot_flags: []const []const u8 = &.{ "-O2", "-w", "-DWASM_RT_USE_MMAP=0", "-DWASM_RT_MEMCHECK_BOUNDS_CHECK=1", "-DWASM_RT_STACK_DEPTH_COUNT=1", "-DWASM_RT_MAX_CALL_STACK_DEPTH=20000", "-DWASM_RT_SKIP_SIGNAL_RECOVERY=1", "-fno-strict-aliasing" };
        const listed = std.Io.Dir.cwd().readFileAlloc(b.graph.io, b.pathJoin(&.{ dir, "files.txt" }), b.allocator, .unlimited) catch
            fatal("cannot read the compiled WebAssembly's file list");
        var aot_files: std.ArrayList([]const u8) = .empty;
        var lines = std.mem.tokenizeAny(u8, listed, "\r\n");
        while (lines.next()) |file| aot_files.append(b.allocator, file) catch @panic("OOM");
        mod.addIncludePath(.{ .cwd_relative = dir });
        mod.addIncludePath(.{ .cwd_relative = b.pathJoin(&.{ wabt.?, "include" }) });
        mod.addIncludePath(.{ .cwd_relative = rt });
        mod.addCSourceFiles(.{ .root = .{ .cwd_relative = dir }, .files = aot_files.items, .flags = aot_flags });
        mod.addCSourceFiles(.{ .root = .{ .cwd_relative = rt }, .files = &.{ "wasm-rt-impl.c", "wasm-rt-exceptions-impl.c" }, .flags = aot_flags });
    }
    mod.addIncludePath(b.path("platform"));
    mod.addIncludePath(b.path("platform/include"));
    // headers only: porf.h includes these whenever the node runtime is in the program
    mod.addIncludePath(b.path("platform/include/stub"));

    const platform_flags = std.mem.concat(b.allocator, []const u8, &.{ &.{ "-O2", "-ffunction-sections", "-fdata-sections" }, hidden }) catch @panic("OOM");
    mod.addCSourceFiles(.{
        .root = b.path("platform"),
        .files = &.{ "porth_gl.c", "porth_gl_stage.c", "porth_glq.c", "porth_canvas.c", "porth_mem.c", "porth_audio.c", "porth_workers.c" },
        .flags = platform_flags,
    });
    if (os == .macos) mod.addCSourceFile(.{ .file = b.path("platform/porth_new.c"), .flags = platform_flags });
    // images stb_image cannot read (WebP, AVIF), through the system's decoders
    if (os == .macos or os == .ios) {
        for ([_][]const u8{ "ImageIO", "CoreGraphics", "CoreFoundation" }) |framework| mod.linkFramework(framework, .{});
    }
    // the name is which directory the program's saved data goes in
    mod.addCSourceFile(.{
        .file = b.path("platform/porth.c"),
        .flags = std.mem.concat(b.allocator, []const u8, &.{
            platform_flags,
            &.{b.fmt("-DPORTH_NAME=\"{s}\"", .{name})},
            if (openxr != null) &.{"-DPORTH_XR"} else &.{},
        }) catch @panic("OOM"),
    });
    // sockets and TLS: quic-zig's, behind the handles in porth_net.zig
    const quic = b.dependency("quic", .{ .target = target, .optimize = .fast });
    const net = b.addObject(.{
        .name = "porth_net",
        .root_module = b.createModule(.{
            .root_source_file = b.path("platform/porth_net.zig"),
            .target = target,
            .optimize = .fast,
            .link_libc = true,
            .strip = release and !symbols,
            .imports = &.{.{ .name = "quic", .module = quic.module("quic") }},
        }),
    });
    mod.addObject(net);
    // the 2d canvas's rasterizer
    const plutovg = b.dependency("plutovg", .{});
    mod.addIncludePath(plutovg.path("include"));
    mod.addCMacro("PLUTOVG_BUILD_STATIC", "1");
    mod.addCSourceFiles(.{
        .root = plutovg.path("source"),
        .files = &.{
            "plutovg-blend.c",  "plutovg-canvas.c", "plutovg-font.c", "plutovg-ft-math.c",   "plutovg-ft-stroker.c",
            "plutovg-matrix.c", "plutovg-paint.c",  "plutovg-path.c", "plutovg-rasterize.c", "plutovg-surface.c",
        },
        .flags = &.{ "-O2", "-ffunction-sections", "-fdata-sections" },
    });
    // plutovg's rasterizer, kept here for its cell pool (platform/plutovg/plutovg-ft-raster.c)
    mod.addIncludePath(plutovg.path("source"));
    mod.addCSourceFiles(.{
        .root = b.path("platform/plutovg"),
        .files = &.{"plutovg-ft-raster.c"},
        // Darwin's setjmp saves the signal mask, two system calls for every shape the rasterizer fills; it never needs it
        .flags = if (os.isDarwin()) &.{ "-O2", "-ffunction-sections", "-fdata-sections", "-Dsetjmp=_setjmp", "-Dlongjmp=_longjmp" } else &.{ "-O2", "-ffunction-sections", "-fdata-sections" },
    });
    // porth's shortcuts into plutovg's canvas state use its private header, included above (plutovg-*.h names, so nothing collides)
    mod.addCSourceFile(.{ .file = b.path("platform/porth_vg.c"), .flags = &.{ "-O2", "-ffunction-sections", "-fdata-sections" } });

    // WebAssembly: runtime/wasm.js calls wasmz's C API. Its package exports the interpreter's module but not the
    // C API's, so the module graph of its build.zig is repeated here, against the pinned commit.
    if (wasm) {
        if (b.lazyDependency("wasmz", .{})) |dep| {
            const options = b.addOptions();
            options.addOption(bool, "profiling", false);
            const payload = b.createModule(.{ .root_source_file = dep.path("src/parser/payload.zig"), .target = target, .optimize = .fast });
            const parser = b.createModule(.{
                .root_source_file = dep.path("src/parser/root.zig"),
                .target = target,
                .optimize = .fast,
                .imports = &.{.{ .name = "payload", .module = payload }},
            });
            const core = b.createModule(.{
                .root_source_file = dep.path("src/core/root.zig"),
                .target = target,
                .optimize = .fast,
                .imports = &.{.{ .name = "payload", .module = payload }},
            });
            const zigrc = b.createModule(.{ .root_source_file = dep.path("src/libs/zigrc/root.zig"), .target = target, .optimize = .fast });
            const interpreter = b.createModule(.{
                .root_source_file = dep.path("src/root.zig"),
                .target = target,
                .optimize = .fast,
                .imports = &.{
                    .{ .name = "zigrc", .module = zigrc },
                    .{ .name = "parser", .module = parser },
                    .{ .name = "payload", .module = payload },
                    .{ .name = "core", .module = core },
                    .{ .name = "build_options", .module = options.createModule() },
                },
            });
            const wasi = b.createModule(.{
                .root_source_file = dep.path("src/wasi/root.zig"),
                .target = target,
                .optimize = .fast,
                .imports = &.{
                    .{ .name = "core", .module = core },
                    .{ .name = "wasmz", .module = interpreter },
                    .{ .name = "build_options", .module = options.createModule() },
                },
            });
            mod.addObject(b.addObject(.{
                .name = "wasmz",
                .root_module = b.createModule(.{
                    .root_source_file = dep.path("src/capi.zig"),
                    .target = target,
                    .optimize = .fast,
                    .link_libc = true,
                    .strip = release and !symbols,
                    .imports = &.{ .{ .name = "wasmz", .module = interpreter }, .{ .name = "wasi", .module = wasi } },
                }),
            }));
            mod.addIncludePath(b.path("platform/vendor"));
        }
    }

    // WebGPU: runtime/webgpu.js calls Dawn through platform/porth_gpu.c
    if (dawn) |dir| {
        mod.addIncludePath(.{ .cwd_relative = b.pathJoin(&.{ dir, "include" }) });
        mod.addCSourceFile(.{
            .file = b.path("platform/porth_gpu.c"),
            .flags = if (release) &.{ "-O2", "-ffunction-sections", "-fdata-sections", "-DPORTH_GPU_FAST" } else &.{ "-O2", "-ffunction-sections", "-fdata-sections" },
        });
        mod.addCSourceFile(.{
            .file = b.path("platform/porth_gpuq.c"),
            .flags = &.{ "-O2", "-ffunction-sections", "-fdata-sections" },
        });
        mod.addObjectFile(.{ .cwd_relative = b.pathJoin(&.{ dir, "lib/libwebgpu_dawn.a" }) });
        if (os == .macos) {
            for ([_][]const u8{ "Metal", "QuartzCore", "IOSurface", "IOKit", "Foundation", "Cocoa" }) |framework| mod.linkFramework(framework, .{});
        }
    }

    // WebXR: runtime/xr.js calls platform/porth_xr.zig, which reaches the system's OpenXR runtime through Khronos's
    // loader, built here from its source
    if (openxr) |dir| {
        const include: std.Build.LazyPath = .{ .cwd_relative = b.pathJoin(&.{ dir, "include" }) };
        const header = b.addTranslateC(.{
            .root_source_file = .{ .cwd_relative = b.pathJoin(&.{ dir, "include/openxr/openxr.h" }) },
            .target = target,
            .optimize = .fast,
        });
        mod.addObject(b.addObject(.{
            .name = "porth_xr",
            .root_module = b.createModule(.{
                .root_source_file = b.path("platform/porth_xr.zig"),
                .target = target,
                .optimize = .fast,
                .link_libc = true,
                .strip = release and !symbols,
                .imports = &.{.{ .name = "openxr", .module = header.createModule() }},
            }),
        }));
        mod.addIncludePath(include);
        mod.addCSourceFile(.{
            .file = b.path("platform/porth_xr_gl.c"),
            .flags = std.mem.concat(b.allocator, []const u8, &.{ platform_flags, &.{b.fmt("-DPORTH_NAME=\"{s}\"", .{name})} }) catch @panic("OOM"),
        });
        const loader_os: []const []const u8 = switch (os) {
            .macos => &.{"-DXR_OS_APPLE"},
            // XR_USE_PLATFORM_WIN32 is what has the loader include windows.h at all
            .windows => &.{ "-DXR_OS_WINDOWS", "-DXR_USE_PLATFORM_WIN32", "-DNOMINMAX" },
            else => &.{"-DXR_OS_LINUX"},
        };
        mod.addCSourceFiles(.{
            .root = .{ .cwd_relative = b.pathJoin(&.{ dir, "src" }) },
            .files = &.{
                "loader/android_utilities.cpp",                  "loader/api_layer_interface.cpp",                "loader/loader_core.cpp",
                "loader/loader_init_data.cpp",                   "loader/loader_instance.cpp",                    "loader/loader_logger.cpp",
                "loader/loader_logger_recorders.cpp",            "loader/loader_properties.cpp",                  "loader/manifest_file.cpp",
                "loader/runtime_interface.cpp",                  "loader/xr_generated_loader.cpp",                "common/filesystem_utils.cpp",
                "common/object_info.cpp",                        "external/jsoncpp/src/lib_json/json_reader.cpp", "external/jsoncpp/src/lib_json/json_value.cpp",
                "external/jsoncpp/src/lib_json/json_writer.cpp",
            },
            .flags = std.mem.concat(b.allocator, []const u8, &.{ loader_os, hidden, &.{
                "-std=c++17",                                    "-O2",                                                  "-w",                                                                     "-fno-rtti", "-ffunction-sections", "-fdata-sections",
                b.fmt("-I{s}", .{b.pathJoin(&.{ dir, "src" })}), b.fmt("-I{s}", .{b.pathJoin(&.{ dir, "src/common" })}), b.fmt("-I{s}", .{b.pathJoin(&.{ dir, "src/external/jsoncpp/include" })}),
            } }) catch @panic("OOM"),
        });
        mod.addCSourceFile(.{
            .file = .{ .cwd_relative = b.pathJoin(&.{ dir, "src/xr_generated_dispatch_table_core.c" }) },
            .flags = std.mem.concat(b.allocator, []const u8, &.{ loader_os, hidden, &.{ "-O2", "-w", "-ffunction-sections", "-fdata-sections" } }) catch @panic("OOM"),
        });
        if (os == .macos) {
            for ([_][]const u8{ "Metal", "Foundation" }) |framework| mod.linkFramework(framework, .{});
        }
    }

    if (stubs) |file| mod.addCSourceFile(.{ .file = .{ .cwd_relative = file }, .flags = &.{"-O1"} });

    // node:url's parser, the one native library a browser-style program really calls into
    const ada = b.dependency("ada", .{});
    mod.addIncludePath(ada.path(""));

    if (ios) {
        // headers only: the app links Apple's SDL3.framework build
        mod.addIncludePath(b.dependency("sdl", .{}).path("include"));
        // litehtml and porth's painter of it are C++, which iOS links with Apple's libc++, as it does ada: bin/porth.js
        // compiles them with Apple's compiler. Its HTML parser is C, and built here
        mod.addCSourceFiles(.{
            .root = b.dependency("litehtml", .{}).path("src/gumbo/src"),
            .files = &.{ "attribute.c", "char_ref.c", "char_ref_gperf.c", "error.c", "parser.c", "string_buffer.c", "string_piece.c", "tag.c", "tokenizer.c", "utf8.c", "util.c", "vector.c" },
            .flags = &.{ "-O2", "-std=c99", "-ffunction-sections", "-fdata-sections" },
        });
    } else {
        mod.linkLibrary(b.dependency("sdl", .{ .target = target, .optimize = .fast }).artifact("SDL3"));
        mod.addCSourceFile(.{
            .file = ada.path("ada.cpp"),
            .flags = std.mem.concat(b.allocator, []const u8, &.{ &.{ "-std=c++20", "-O2", "-fno-exceptions", "-fno-rtti", "-ffunction-sections", "-fdata-sections" }, hidden }) catch @panic("OOM"),
        });
        // the page's HTML and CSS: litehtml lays them out (gumbo parses), porth_html.cpp paints them with plutovg and
        // nanosvg (litehtml's copy, for SVG images)
        const litehtml = b.dependency("litehtml", .{});
        mod.addCSourceFiles(.{
            .root = litehtml.path("src/gumbo/src"),
            .files = &.{ "attribute.c", "char_ref.c", "char_ref_gperf.c", "error.c", "parser.c", "string_buffer.c", "string_piece.c", "tag.c", "tokenizer.c", "utf8.c", "util.c", "vector.c" },
            .flags = &.{ "-O2", "-std=c99", "-ffunction-sections", "-fdata-sections" },
        });
        const cxx = std.mem.concat(b.allocator, []const u8, &.{ &.{ "-std=c++17", "-O2", "-ffunction-sections", "-fdata-sections", "-Wno-everything" }, hidden }) catch @panic("OOM");
        mod.addCSourceFiles(.{
            .root = litehtml.path("src"),
            .files = &.{
                "codepoint.cpp",         "css_length.cpp",         "css_grid.cpp",           "grid_placement.cpp",    "grid_sizing.cpp",
                "css_selector.cpp",      "css_tokenizer.cpp",      "css_parser.cpp",         "document.cpp",          "document_container.cpp",
                "control_text_layout.cpp", "el_anchor.cpp",        "el_base.cpp",            "el_before_after.cpp",   "el_body.cpp",
                "el_break.cpp",          "el_button.cpp",          "el_cdata.cpp",           "el_comment.cpp",        "el_div.cpp",
                "element.cpp",           "el_font.cpp",            "el_image.cpp",           "el_input.cpp",          "el_label.cpp",
                "el_link.cpp",           "el_form.cpp",            "el_optgroup.cpp",        "el_option.cpp",         "el_para.cpp",
                "el_script.cpp",         "el_select.cpp",          "el_space.cpp",           "el_style.cpp",          "el_svg.cpp",
                "el_table.cpp",          "el_td.cpp",              "el_text.cpp",            "el_textarea.cpp",       "el_title.cpp",
                "el_tr.cpp",             "encodings.cpp",          "html.cpp",               "html_tag.cpp",          "html_microsyntaxes.cpp",
                "iterators.cpp",         "media_query.cpp",        "style.cpp",              "stylesheet.cpp",        "table.cpp",
                "url.cpp",               "url_path.cpp",           "utf8_strings.cpp",       "web_color.cpp",         "num_cvt.cpp",
                "strtod.cpp",            "string_id.cpp",          "css_properties.cpp",     "css_borders.cpp",
                "render_block_context.cpp", "render_block.cpp",     "render_item.cpp",     "render_multicol.cpp",   "render_inline_context.cpp",
                "render_table.cpp",      "render_image.cpp",      "formatting_context.cpp",
                          "gradient.cpp",          "mask.cpp",
                "render_text.cpp",
            },
            .flags = cxx,
        });
        mod.addIncludePath(litehtml.path("include"));
        mod.addIncludePath(litehtml.path("include/litehtml"));
        mod.addIncludePath(litehtml.path("src/gumbo/src"));
        // its internal headers, for porth's copies of its files (platform/litehtml)
        mod.addIncludePath(litehtml.path("src"));
        mod.addIncludePath(litehtml.path("containers/cairo/nanosvg"));
        // litehtml's line boxes, grids, flex containers and backgrounds, each with a change of porth's (see the files)
        mod.addCSourceFile(.{ .file = b.path("platform/litehtml/line_box.cpp"), .flags = cxx });
        mod.addCSourceFile(.{ .file = b.path("platform/litehtml/render_grid.cpp"), .flags = cxx });
        mod.addCSourceFile(.{ .file = b.path("platform/litehtml/render_flex.cpp"), .flags = cxx });
        mod.addCSourceFile(.{ .file = b.path("platform/litehtml/flex_item.cpp"), .flags = cxx });
        mod.addCSourceFile(.{ .file = b.path("platform/litehtml/flex_line.cpp"), .flags = cxx });
        mod.addCSourceFile(.{ .file = b.path("platform/litehtml/background.cpp"), .flags = cxx });
        mod.addCSourceFile(.{ .file = b.path("platform/porth_html.cpp"), .flags = cxx });
        mod.addCSourceFile(.{ .file = b.path("platform/porth_svg.cpp"), .flags = cxx });
    }

    if (os == .macos) mod.addRPathSpecial("@executable_path");

    b.installArtifact(artifact);

    if (angle) |dir| {
        const libs: []const []const u8 = switch (os) {
            .macos => &.{ "libEGL.dylib", "libGLESv2.dylib" },
            .windows => &.{ "libEGL.dll", "libGLESv2.dll" },
            else => &.{},
        };
        for (libs) |lib| {
            const src: std.Build.LazyPath = .{ .cwd_relative = b.pathJoin(&.{ dir, lib }) };
            b.getInstallStep().dependOn(&b.addInstallFileWithDir(src, .bin, lib).step);
        }
    }
}

fn fatal(message: []const u8) noreturn {
    std.log.err("{s}", .{message});
    std.process.exit(1);
}
