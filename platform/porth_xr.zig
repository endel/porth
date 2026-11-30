//! WebXR's device model over OpenXR: one session, its reference spaces, the frame loop and one projection layer.
//! Nothing here knows a graphics API or porth: the host passes its binding and reads images back (porth_xr.h).

const std = @import("std");
const xr = @import("openxr");

const max_views = 2;
const view_floats = 23;
const stereo = xr.XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO;
const identity: xr.XrPosef = .{ .orientation = .{ .x = 0, .y = 0, .z = 0, .w = 1 }, .position = .{ .x = 0, .y = 0, .z = 0 } };

/// porth_xr.h's reference space numbers.
const Space = enum(c_int) { viewer, local, local_floor, bounded_floor, unbounded };
const space_count = 5;

const State = enum(c_int) { ended = -1, none = 0, idle = 1, hidden = 2, visible = 3, focused = 4 };

var asked = false;
var instance: xr.XrInstance = null;
var system: xr.XrSystemId = 0;
var has_local_floor = false;
var eye_width: u32 = 0;
var eye_height: u32 = 0;

var session: xr.XrSession = null;
var running = false;
var state: State = .none;
var blend: xr.XrEnvironmentBlendMode = xr.XR_ENVIRONMENT_BLEND_MODE_OPAQUE;
var spaces: [space_count]xr.XrSpace = @splat(null);
var swapchain: xr.XrSwapchain = null;
var swapchain_width: u32 = 0;
var swapchain_height: u32 = 0;

// the frame between porth_xr_frame_begin and porth_xr_frame_end
var in_frame = false;
var display_time: xr.XrTime = 0;
var acquired = false;
var released = false;
/// Where the eyes are in local space: what the layer is submitted with, whichever space the page drew in.
var layer_views: [max_views]xr.XrView = undefined;
var layer_view_count: u32 = 0;

fn debugging() bool {
    return std.c.getenv("PORTH_DEBUG") != null;
}

fn ok(result: xr.XrResult, comptime what: []const u8) bool {
    if (result >= 0) return true;
    std.debug.print("porth: xr: " ++ what ++ " failed ({d})\n", .{result});
    return false;
}

fn make(comptime T: type, kind: xr.XrStructureType) T {
    var value = std.mem.zeroes(T);
    value.type = kind;
    return value;
}

fn version(major: u64, minor: u64, patch: u64) u64 {
    return (major << 48) | (minor << 32) | patch;
}

export fn porth_xr_init(app_name: [*:0]const u8, graphics_extension: [*:0]const u8) c_int {
    if (asked) return @intFromBool(instance != null);
    asked = true;

    // no runtime installed is the usual case, and not worth a word
    var count: u32 = 0;
    if (xr.xrEnumerateInstanceExtensionProperties(null, 0, &count, null) < 0 or count == 0) return 0;
    const properties = std.heap.c_allocator.alloc(xr.XrExtensionProperties, count) catch return 0;
    defer std.heap.c_allocator.free(properties);
    for (properties) |*p| p.* = make(xr.XrExtensionProperties, xr.XR_TYPE_EXTENSION_PROPERTIES);
    if (!ok(xr.xrEnumerateInstanceExtensionProperties(null, count, &count, properties.ptr), "listing the runtime's extensions")) return 0;

    const wanted = std.mem.span(graphics_extension);
    var has_graphics = false;
    for (properties[0..count]) |*p| {
        const name = std.mem.sliceTo(&p.extensionName, 0);
        if (std.mem.eql(u8, name, wanted)) has_graphics = true;
        if (std.mem.eql(u8, name, "XR_EXT_local_floor")) has_local_floor = true;
    }
    if (!has_graphics) {
        if (debugging()) std.debug.print("porth: xr: the runtime has no {s}\n", .{wanted});
        return 0;
    }

    var extensions: [2][*c]const u8 = .{ graphics_extension, "XR_EXT_local_floor" };
    var info = make(xr.XrInstanceCreateInfo, xr.XR_TYPE_INSTANCE_CREATE_INFO);
    const name = std.mem.span(app_name);
    const n = @min(name.len, info.applicationInfo.applicationName.len - 1);
    @memcpy(info.applicationInfo.applicationName[0..n], name[0..n]);
    // 1.0: every runtime has it, and what 1.1 folded in is asked for by extension
    info.applicationInfo.apiVersion = version(1, 0, 0);
    info.enabledExtensionCount = if (has_local_floor) 2 else 1;
    info.enabledExtensionNames = &extensions;
    if (!ok(xr.xrCreateInstance(&info, &instance), "xrCreateInstance")) {
        instance = null;
        return 0;
    }

    var get = make(xr.XrSystemGetInfo, xr.XR_TYPE_SYSTEM_GET_INFO);
    get.formFactor = xr.XR_FORM_FACTOR_HEAD_MOUNTED_DISPLAY;
    // a runtime with no headset connected: no session can be had, and the page is told so
    if (xr.xrGetSystem(instance, &get, &system) < 0) return fail();

    var views: [max_views]xr.XrViewConfigurationView = @splat(make(xr.XrViewConfigurationView, xr.XR_TYPE_VIEW_CONFIGURATION_VIEW));
    var view_count: u32 = 0;
    if (!ok(xr.xrEnumerateViewConfigurationViews(instance, system, stereo, max_views, &view_count, &views), "reading the headset's views")) return fail();
    eye_width = views[0].recommendedImageRectWidth;
    eye_height = views[0].recommendedImageRectHeight;

    if (debugging()) {
        var about = make(xr.XrInstanceProperties, xr.XR_TYPE_INSTANCE_PROPERTIES);
        _ = xr.xrGetInstanceProperties(instance, &about);
        std.debug.print("porth: xr: {s}, {d}x{d} an eye\n", .{ std.mem.sliceTo(&about.runtimeName, 0), eye_width, eye_height });
    }
    return 1;
}

fn fail() c_int {
    _ = xr.xrDestroyInstance(instance);
    instance = null;
    return 0;
}

export fn porth_xr_instance() ?*anyopaque {
    return @ptrCast(instance);
}

export fn porth_xr_system() u64 {
    return system;
}

export fn porth_xr_function(name: [*:0]const u8) ?*const anyopaque {
    var function: xr.PFN_xrVoidFunction = null;
    if (instance == null or xr.xrGetInstanceProcAddr(instance, name, &function) < 0) return null;
    return @ptrCast(function);
}

/// The blend mode a session of `mode` shows with, or null when the headset has none for it.
fn blendFor(mode: c_int) ?xr.XrEnvironmentBlendMode {
    var modes: [8]xr.XrEnvironmentBlendMode = undefined;
    var count: u32 = 0;
    if (instance == null or xr.xrEnumerateEnvironmentBlendModes(instance, system, stereo, modes.len, &count, &modes) < 0) return null;
    for (modes[0..count]) |m| {
        const opaque_mode = m == xr.XR_ENVIRONMENT_BLEND_MODE_OPAQUE;
        if ((mode == 1) == opaque_mode) return m;
    }
    return null;
}

export fn porth_xr_supports(mode: c_int) c_int {
    return @intFromBool((mode == 1 or mode == 2) and blendFor(mode) != null);
}

export fn porth_xr_view_size(width: *u32, height: *u32) void {
    width.* = eye_width;
    height.* = eye_height;
}

export fn porth_xr_begin(mode: c_int, graphics_binding: *const anyopaque) c_int {
    if (instance == null or session != null) return 0;
    blend = blendFor(mode) orelse return 0;
    var info = make(xr.XrSessionCreateInfo, xr.XR_TYPE_SESSION_CREATE_INFO);
    info.next = graphics_binding;
    info.systemId = system;
    if (!ok(xr.xrCreateSession(instance, &info, &session), "xrCreateSession")) {
        session = null;
        return 0;
    }
    state = .idle;
    running = false;
    in_frame = false;
    // the layer's poses are in local space, so it is there whatever the page asks for
    if (spaceOf(.local) == null) {
        destroySession();
        state = .none;
        return 0;
    }
    return 1;
}

fn referenceSpace(kind: xr.XrReferenceSpaceType, pose: xr.XrPosef) xr.XrSpace {
    var info = make(xr.XrReferenceSpaceCreateInfo, xr.XR_TYPE_REFERENCE_SPACE_CREATE_INFO);
    info.referenceSpaceType = kind;
    info.poseInReferenceSpace = pose;
    var space: xr.XrSpace = null;
    if (xr.xrCreateReferenceSpace(session, &info, &space) < 0) return null;
    return space;
}

fn hasStage() bool {
    var kinds: [16]xr.XrReferenceSpaceType = undefined;
    var count: u32 = 0;
    if (xr.xrEnumerateReferenceSpaces(session, kinds.len, &count, &kinds) < 0) return false;
    return std.mem.indexOfScalar(xr.XrReferenceSpaceType, kinds[0..count], xr.XR_REFERENCE_SPACE_TYPE_STAGE) != null;
}

fn spaceOf(which: Space) xr.XrSpace {
    const slot = &spaces[@intCast(@backingInt(which))];
    if (slot.* != null or session == null) return slot.*;
    slot.* = switch (which) {
        .viewer => referenceSpace(xr.XR_REFERENCE_SPACE_TYPE_VIEW, identity),
        .local, .unbounded => referenceSpace(xr.XR_REFERENCE_SPACE_TYPE_LOCAL, identity),
        .bounded_floor => if (hasStage()) referenceSpace(xr.XR_REFERENCE_SPACE_TYPE_STAGE, identity) else null,
        .local_floor => floor: {
            if (has_local_floor) break :floor referenceSpace(xr.XR_REFERENCE_SPACE_TYPE_LOCAL_FLOOR_EXT, identity);
            if (hasStage()) break :floor referenceSpace(xr.XR_REFERENCE_SPACE_TYPE_STAGE, identity);
            // no floor is known: a seated eye height below where the session started, as WebXR allows an estimate
            var below = identity;
            below.position.y = -1.5;
            break :floor referenceSpace(xr.XR_REFERENCE_SPACE_TYPE_LOCAL, below);
        },
    };
    return slot.*;
}

export fn porth_xr_formats(out: [*]i64, capacity: c_int) c_int {
    if (session == null or capacity <= 0) return 0;
    var count: u32 = 0;
    if (!ok(xr.xrEnumerateSwapchainFormats(session, @intCast(capacity), &count, out), "listing swapchain formats")) return 0;
    return @intCast(count);
}

export fn porth_xr_swapchain(format: i64, width: u32, height: u32) c_int {
    if (session == null or swapchain != null) return 0;
    var info = make(xr.XrSwapchainCreateInfo, xr.XR_TYPE_SWAPCHAIN_CREATE_INFO);
    info.usageFlags = xr.XR_SWAPCHAIN_USAGE_COLOR_ATTACHMENT_BIT | xr.XR_SWAPCHAIN_USAGE_SAMPLED_BIT;
    info.format = format;
    info.sampleCount = 1;
    info.width = width;
    info.height = height;
    info.faceCount = 1;
    info.arraySize = 1;
    info.mipCount = 1;
    if (!ok(xr.xrCreateSwapchain(session, &info, &swapchain), "xrCreateSwapchain")) {
        swapchain = null;
        return 0;
    }
    swapchain_width = width;
    swapchain_height = height;
    var count: u32 = 0;
    if (!ok(xr.xrEnumerateSwapchainImages(swapchain, 0, &count, null), "counting swapchain images")) return 0;
    return @intCast(count);
}

export fn porth_xr_images(images: *anyopaque, count: c_int) c_int {
    if (swapchain == null or count <= 0) return 0;
    var got: u32 = 0;
    return @intFromBool(ok(xr.xrEnumerateSwapchainImages(swapchain, @intCast(count), &got, @ptrCast(@alignCast(images))), "reading swapchain images"));
}

fn destroySession() void {
    // its spaces and swapchain go with it
    if (session != null) _ = xr.xrDestroySession(session);
    session = null;
    swapchain = null;
    spaces = @splat(null);
    running = false;
    in_frame = false;
}

export fn porth_xr_poll() c_int {
    if (instance == null) return 0;
    if (state == .ended) state = .none;
    while (true) {
        var event = make(xr.XrEventDataBuffer, xr.XR_TYPE_EVENT_DATA_BUFFER);
        if (xr.xrPollEvent(instance, &event) != xr.XR_SUCCESS) break;
        if (event.type != xr.XR_TYPE_EVENT_DATA_SESSION_STATE_CHANGED) continue;
        const change: *const xr.XrEventDataSessionStateChanged = @ptrCast(&event);
        if (change.session != session) continue;
        switch (change.state) {
            xr.XR_SESSION_STATE_READY => {
                var begin = make(xr.XrSessionBeginInfo, xr.XR_TYPE_SESSION_BEGIN_INFO);
                begin.primaryViewConfigurationType = stereo;
                running = ok(xr.xrBeginSession(session, &begin), "xrBeginSession");
                if (running) state = .hidden;
            },
            xr.XR_SESSION_STATE_SYNCHRONIZED => state = .hidden,
            xr.XR_SESSION_STATE_VISIBLE => state = .visible,
            xr.XR_SESSION_STATE_FOCUSED => state = .focused,
            xr.XR_SESSION_STATE_STOPPING => {
                _ = xr.xrEndSession(session);
                running = false;
            },
            xr.XR_SESSION_STATE_EXITING, xr.XR_SESSION_STATE_LOSS_PENDING => {
                destroySession();
                state = .ended;
                return @backingInt(state);
            },
            else => {},
        }
    }
    return @backingInt(state);
}

export fn porth_xr_frame_begin() c_int {
    if (!running or in_frame) return -1;
    var frame = make(xr.XrFrameState, xr.XR_TYPE_FRAME_STATE);
    if (!ok(xr.xrWaitFrame(session, null, &frame), "xrWaitFrame")) return -1;
    if (!ok(xr.xrBeginFrame(session, null), "xrBeginFrame")) return -1;
    in_frame = true;
    acquired = false;
    released = false;
    display_time = frame.predictedDisplayTime;
    layer_view_count = 0;
    if (frame.shouldRender == 0) return 0;
    layer_view_count = locate(spaceOf(.local), &layer_views);
    return @intFromBool(layer_view_count > 0);
}

/// Each eye's pose and field of view in `space` at the frame's display time. 0 without a tracked pose.
fn locate(space: xr.XrSpace, views: *[max_views]xr.XrView) u32 {
    if (space == null) return 0;
    views.* = @splat(make(xr.XrView, xr.XR_TYPE_VIEW));
    var info = make(xr.XrViewLocateInfo, xr.XR_TYPE_VIEW_LOCATE_INFO);
    info.viewConfigurationType = stereo;
    info.displayTime = display_time;
    info.space = space;
    var view_state = make(xr.XrViewState, xr.XR_TYPE_VIEW_STATE);
    var count: u32 = 0;
    if (xr.xrLocateViews(session, &info, &view_state, max_views, &count, views) < 0) return 0;
    const valid = xr.XR_VIEW_STATE_ORIENTATION_VALID_BIT | xr.XR_VIEW_STATE_POSITION_VALID_BIT;
    if (view_state.viewStateFlags & valid != valid) return 0;
    return count;
}

/// A GL projection matrix (column-major, depth -1..1) for an asymmetric field of view. `far` may be infinite.
fn projection(fov: xr.XrFovf, near: f32, far: f32, m: *[16]f32) void {
    const left = @tan(fov.angleLeft);
    const right = @tan(fov.angleRight);
    const up = @tan(fov.angleUp);
    const down = @tan(fov.angleDown);
    const width = right - left;
    const height = up - down;
    m.* = @splat(0);
    m[0] = 2 / width;
    m[5] = 2 / height;
    m[8] = (right + left) / width;
    m[9] = (up + down) / height;
    m[11] = -1;
    if (std.math.isInf(far)) {
        m[10] = -1;
        m[14] = -2 * near;
    } else {
        m[10] = -(far + near) / (far - near);
        m[14] = -(2 * far * near) / (far - near);
    }
}

fn writePose(pose: xr.XrPosef, out: [*]f32) void {
    out[0] = pose.position.x;
    out[1] = pose.position.y;
    out[2] = pose.position.z;
    out[3] = pose.orientation.x;
    out[4] = pose.orientation.y;
    out[5] = pose.orientation.z;
    out[6] = pose.orientation.w;
}

export fn porth_xr_views(space: c_int, depth_near: f64, depth_far: f64, out: [*]f32) c_int {
    if (!in_frame or space < 0 or space >= space_count) return 0;
    var views: [max_views]xr.XrView = undefined;
    const count = locate(spaceOf(@fromBackingInt(@intCast(space))), &views);
    for (views[0..count], 0..) |view, i| {
        const at = out + i * view_floats;
        writePose(view.pose, at);
        projection(view.fov, @floatCast(depth_near), @floatCast(depth_far), @ptrCast(at + 7));
    }
    return @intCast(count);
}

export fn porth_xr_locate(space: c_int, base: c_int, out: [*]f32) c_int {
    if (!in_frame or space < 0 or space >= space_count or base < 0 or base >= space_count) return 0;
    const from = spaceOf(@fromBackingInt(@intCast(space)));
    const to = spaceOf(@fromBackingInt(@intCast(base)));
    if (from == null or to == null) return 0;
    var location = make(xr.XrSpaceLocation, xr.XR_TYPE_SPACE_LOCATION);
    if (xr.xrLocateSpace(from, to, display_time, &location) < 0) return 0;
    const valid = xr.XR_SPACE_LOCATION_ORIENTATION_VALID_BIT | xr.XR_SPACE_LOCATION_POSITION_VALID_BIT;
    if (location.locationFlags & valid != valid) return 0;
    writePose(location.pose, out);
    return 1;
}

export fn porth_xr_acquire() c_int {
    if (!in_frame or swapchain == null or acquired) return -1;
    var index: u32 = 0;
    if (!ok(xr.xrAcquireSwapchainImage(swapchain, null, &index), "xrAcquireSwapchainImage")) return -1;
    acquired = true;
    var wait = make(xr.XrSwapchainImageWaitInfo, xr.XR_TYPE_SWAPCHAIN_IMAGE_WAIT_INFO);
    wait.timeout = xr.XR_INFINITE_DURATION;
    if (!ok(xr.xrWaitSwapchainImage(swapchain, &wait), "xrWaitSwapchainImage")) return -1;
    return @intCast(index);
}

export fn porth_xr_release() void {
    if (!acquired or released) return;
    released = ok(xr.xrReleaseSwapchainImage(swapchain, null), "xrReleaseSwapchainImage");
}

export fn porth_xr_frame_end() void {
    if (!in_frame) return;
    in_frame = false;
    // an image taken and not handed back would never come round again
    if (acquired and !released) porth_xr_release();

    var views: [max_views]xr.XrCompositionLayerProjectionView = undefined;
    var layer = make(xr.XrCompositionLayerProjection, xr.XR_TYPE_COMPOSITION_LAYER_PROJECTION);
    var layers: [1][*c]const xr.XrCompositionLayerBaseHeader = .{@ptrCast(&layer)};
    const shown = released and layer_view_count > 0;
    if (shown) {
        const width: i32 = @intCast(swapchain_width / layer_view_count);
        for (layer_views[0..layer_view_count], 0..) |view, i| {
            views[i] = make(xr.XrCompositionLayerProjectionView, xr.XR_TYPE_COMPOSITION_LAYER_PROJECTION_VIEW);
            views[i].pose = view.pose;
            views[i].fov = view.fov;
            views[i].subImage.swapchain = swapchain;
            views[i].subImage.imageRect = .{ .offset = .{ .x = width * @as(i32, @intCast(i)), .y = 0 }, .extent = .{ .width = width, .height = @intCast(swapchain_height) } };
        }
        layer.space = spaces[@backingInt(Space.local)];
        layer.viewCount = layer_view_count;
        layer.views = &views;
        if (blend == xr.XR_ENVIRONMENT_BLEND_MODE_ALPHA_BLEND) layer.layerFlags = xr.XR_COMPOSITION_LAYER_BLEND_TEXTURE_SOURCE_ALPHA_BIT;
    }
    var end = make(xr.XrFrameEndInfo, xr.XR_TYPE_FRAME_END_INFO);
    end.displayTime = display_time;
    end.environmentBlendMode = blend;
    end.layerCount = if (shown) 1 else 0;
    end.layers = if (shown) &layers else null;
    _ = ok(xr.xrEndFrame(session, &end), "xrEndFrame");
}

export fn porth_xr_end() void {
    if (session == null) return;
    // a session the runtime never started has no exit to ask for
    if (!running or xr.xrRequestExitSession(session) < 0) {
        destroySession();
        state = .ended;
    }
}
