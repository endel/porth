//! WebTransport for the runtime: one quic-zig client per session, driven by the runtime's polls.
//! What the connection reports is queued as records the runtime reads one at a time (runtime/webtransport.js
//! has the other end of the format).

const std = @import("std");
const quic = @import("quic");
const sys = quic.sys;
const posix = std.posix;
const event_loop = quic.event_loop;
const Header = quic.qpack.Header;

const gpa = std.heap.c_allocator;
const max_sessions = 64;
const max_addresses = 4;
/// How long the first address has before the next is tried beside it: localhost may be ::1 or 127.0.0.1,
/// and UDP never says nobody is listening.
const stagger_ns = 300 * std.time.ns_per_ms;

const Event = enum(u8) { ready = 1, rejected, closed, draining, bidi_stream, uni_stream, stream_data, stream_reset, stop_sending, datagram, writable, failed };

/// One address being tried. Its callbacks count only once it is the session's attempt.
const Handler = struct {
    pub const protocol: event_loop.Protocol = .webtransport;

    wt: *Wt,
    index: usize,

    /// Whether this attempt speaks for the session: the first to hear from the server does.
    fn chosen(self: *Handler) bool {
        if (self.wt.winner == null) self.wt.winner = self.index;
        return self.wt.winner == self.index;
    }

    pub fn onSessionReady(self: *Handler, _: *event_loop.ClientSession, session_id: u64, headers: []const Header) void {
        if (!self.chosen()) return;
        self.wt.session_id = session_id;
        var list: std.ArrayList(u8) = .empty;
        defer list.deinit(gpa);
        for (headers) |h| {
            list.appendSlice(gpa, h.name) catch return;
            list.append(gpa, 0) catch return;
            list.appendSlice(gpa, h.value) catch return;
            list.append(gpa, 0) catch return;
        }
        self.wt.push(.ready, session_id, 0, list.items);
    }
    pub fn onSessionRejected(self: *Handler, _: *event_loop.ClientSession, _: u64, status: []const u8) void {
        if (!self.chosen()) return;
        self.wt.ended = true;
        self.wt.push(.rejected, 0, 0, status);
    }
    pub fn onSessionClosed(self: *Handler, _: *event_loop.ClientSession, _: u64, code: u32, reason: []const u8, abrupt: bool) void {
        if (!self.chosen()) return;
        self.wt.ended = true;
        self.wt.push(.closed, @intFromBool(abrupt), code, reason);
    }
    pub fn onSessionDraining(self: *Handler, _: *event_loop.ClientSession, _: u64) void {
        if (self.chosen()) self.wt.push(.draining, 0, 0, "");
    }
    pub fn onBidiStream(self: *Handler, _: *event_loop.ClientSession, _: u64, stream_id: u64) void {
        if (self.chosen()) self.wt.push(.bidi_stream, stream_id, 0, "");
    }
    pub fn onUniStream(self: *Handler, _: *event_loop.ClientSession, _: u64, stream_id: u64) void {
        if (self.chosen()) self.wt.push(.uni_stream, stream_id, 0, "");
    }
    pub fn onStreamData(self: *Handler, _: *event_loop.ClientSession, stream_id: u64, data: []const u8, fin: bool) void {
        if (self.chosen()) self.wt.push(.stream_data, stream_id, @intFromBool(fin), data);
    }
    pub fn onStreamReset(self: *Handler, _: *event_loop.ClientSession, _: u64, stream_id: u64, code: u32) void {
        if (self.chosen()) self.wt.push(.stream_reset, stream_id, code, "");
    }
    pub fn onStopSending(self: *Handler, _: *event_loop.ClientSession, _: u64, stream_id: u64, code: u32) void {
        if (self.chosen()) self.wt.push(.stop_sending, stream_id, code, "");
    }
    pub fn onDatagram(self: *Handler, _: *event_loop.ClientSession, _: u64, data: []const u8) void {
        if (self.chosen()) self.wt.push(.datagram, 0, 0, data);
    }
};

const Client = event_loop.Client(Handler);
const Attempt = struct { handler: Handler, client: Client, over: bool = false };

const Address = struct { text: [64]u8 = undefined, len: usize = 0, ipv6: bool = false };

const Wt = struct {
    /// Owned, and read by the clients for as long as they live.
    host: []u8,
    path: []u8,
    header_text: []u8,
    headers: []Header,
    hashes: [][32]u8,
    port: u16,
    /// Streams the server may have open at once, when the page expects more than quic-zig's default.
    bidi_streams: u64 = 0,
    uni_streams: u64 = 0,

    addresses: [max_addresses]Address = undefined,
    address_count: usize = 0,
    attempts: [max_addresses]?*Attempt = @splat(null),
    started: usize = 0,
    last_start: i64 = 0,
    winner: ?usize = null,
    session_id: u64 = 0,
    /// The session's end has been reported: nothing more follows.
    ended: bool = false,

    /// Records waiting for the runtime: u32 length, then kind, id, code and payload.
    events: std.ArrayList(u8) = .empty,
    read_at: usize = 0,

    fn push(self: *Wt, kind: Event, id: u64, code: u32, payload: []const u8) void {
        var head: [17]u8 = undefined;
        std.mem.writeInt(u32, head[0..4], @intCast(13 + payload.len), .little);
        head[4] = @intFromEnum(kind);
        std.mem.writeInt(u64, head[5..13], id, .little);
        std.mem.writeInt(u32, head[13..17], code, .little);
        self.events.ensureUnusedCapacity(gpa, head.len + payload.len) catch return;
        self.events.appendSliceAssumeCapacity(&head);
        self.events.appendSliceAssumeCapacity(payload);
    }

    fn fail(self: *Wt, comptime what: []const u8, err: anyerror) void {
        if (self.ended) return;
        self.ended = true;
        var buf: [160]u8 = undefined;
        const text = std.fmt.bufPrint(&buf, what ++ ": {s}", .{@errorName(err)}) catch what;
        self.push(.failed, 0, 0, text);
    }

    /// Starts the next address. False when none is left or it could not start.
    fn startNext(self: *Wt) bool {
        while (self.started < self.address_count) {
            const index = self.started;
            self.started += 1;
            self.last_start = sys.nanoTimestamp();
            const address = &self.addresses[index];
            const attempt = gpa.create(Attempt) catch return false;
            var conn_config: quic.connection.ConnectionConfig = .{};
            conn_config.max_datagram_frame_size = 65536;
            conn_config.initial_max_streams_bidi = @max(conn_config.initial_max_streams_bidi, self.bidi_streams);
            conn_config.initial_max_streams_uni = @max(conn_config.initial_max_streams_uni, self.uni_streams);
            attempt.handler = .{ .wt = self, .index = index };
            attempt.over = false;
            attempt.client = Client.init(gpa, &attempt.handler, .{
                .address = address.text[0..address.len],
                .port = self.port,
                .server_name = self.host,
                .path = self.path,
                .connect_headers = self.headers,
                .ca = if (self.hashes.len > 0) .{ .pinned_hashes = self.hashes } else .system,
                // PORTH_TLS_INSECURE=1 accepts any certificate: a development server's self-signed one.
                // Not when the page pinned one: then only that certificate will do
                .skip_cert_verify = self.hashes.len == 0 and sys.getenv("PORTH_TLS_INSECURE") != null,
                .conn_config = conn_config,
                .ipv6 = address.ipv6,
            }) catch |err| {
                gpa.destroy(attempt);
                if (self.started == self.address_count and self.live() == 0) self.fail("could not start the connection", err);
                continue;
            };
            self.attempts[index] = attempt;
            return true;
        }
        return false;
    }

    fn live(self: *Wt) usize {
        var n: usize = 0;
        for (self.attempts) |slot| if (slot) |a| {
            if (!a.over) n += 1;
        };
        return n;
    }

    /// Moves every attempt along, and settles which one is the session.
    fn pump(self: *Wt) void {
        for (self.attempts, 0..) |slot, index| {
            const attempt = slot orelse continue;
            if (attempt.over) continue;
            // the others stop once one has been answered
            if (self.winner) |w| if (w != index) {
                attempt.client.stop();
                attempt.over = true;
                continue;
            };
            attempt.client.tick() catch {};
            if (attempt.client.conn.isClosed()) {
                attempt.over = true;
                // the server was there and the connection still failed (its certificate, say): no other
                // address will do better
                if (self.winner == null and attempt.client.conn.getStats().packets_received > 0) self.winner = index;
            }
        }
        if (self.winner) |w| {
            const attempt = self.attempts[w].?;
            // the connection ended and no close was reported for the session
            if (attempt.over and !self.ended) self.connectionLost(attempt);
            return;
        }
        if (self.ended) return;
        const waited = sys.nanoTimestamp() - self.last_start;
        if (self.live() == 0 or waited > stagger_ns) {
            if (!self.startNext() and self.live() == 0 and !self.ended) {
                // every address was tried: the last one's error is the report
                var i = self.address_count;
                while (i > 0) : (i -= 1) if (self.attempts[i - 1]) |a| return self.connectionLost(a);
                self.fail("could not connect", error.NoAddress);
            }
        }
    }

    fn connectionLost(self: *Wt, attempt: *Attempt) void {
        self.ended = true;
        var buf: [300]u8 = undefined;
        const text = if (attempt.client.conn.local_err) |*e|
            std.fmt.bufPrint(&buf, "the connection closed ({s} error {d}{s}{s})", .{ if (e.is_app) "application" else "transport", e.code, if (e.reason().len > 0) ": " else "", e.reason() }) catch "the connection closed"
        else
            "the connection closed";
        self.push(.failed, 0, 0, text);
    }

    /// The winning attempt's session, for a call from the runtime.
    fn session(self: *Wt) ?event_loop.ClientSession {
        const attempt = self.attempts[self.winner orelse return null] orelse return null;
        if (attempt.over) return null;
        return attempt.client.clientSession();
    }

    fn deinit(self: *Wt) void {
        for (self.attempts) |slot| if (slot) |attempt| {
            if (!attempt.over) {
                attempt.client.stop();
                // a moment for the close to leave: the server would otherwise wait out its idle timeout
                for (0..4) |_| attempt.client.tick() catch break;
            }
            attempt.client.deinit();
            gpa.destroy(attempt);
        };
        self.events.deinit(gpa);
        gpa.free(self.host);
        gpa.free(self.path);
        gpa.free(self.header_text);
        gpa.free(self.headers);
        gpa.free(self.hashes);
        gpa.destroy(self);
    }
};

var sessions: [max_sessions]?*Wt = @splat(null);

fn wtOf(handle: c_int) ?*Wt {
    if (handle < 0 or handle >= max_sessions) return null;
    return sessions[@intCast(handle)];
}

fn describe(address: *Address, info: *const sys.netdb.addrinfo) bool {
    const addr = info.addr orelse return false;
    if (addr.family == posix.AF.INET) {
        const in: *const posix.sockaddr.in = @ptrCast(@alignCast(addr));
        const b: [4]u8 = @bitCast(in.addr);
        address.len = (std.fmt.bufPrint(&address.text, "{d}.{d}.{d}.{d}", .{ b[0], b[1], b[2], b[3] }) catch return false).len;
        address.ipv6 = false;
        return true;
    }
    if (addr.family == posix.AF.INET6) {
        const in6: *const posix.sockaddr.in6 = @ptrCast(@alignCast(addr));
        const b = in6.addr;
        address.len = (std.fmt.bufPrint(&address.text, "{x}:{x}:{x}:{x}:{x}:{x}:{x}:{x}", .{
            @as(u16, b[0]) << 8 | b[1],   @as(u16, b[2]) << 8 | b[3],   @as(u16, b[4]) << 8 | b[5],   @as(u16, b[6]) << 8 | b[7],
            @as(u16, b[8]) << 8 | b[9],   @as(u16, b[10]) << 8 | b[11], @as(u16, b[12]) << 8 | b[13], @as(u16, b[14]) << 8 | b[15],
        }) catch return false).len;
        address.ipv6 = true;
        return true;
    }
    return false;
}

/// A handle, or -1 when the host cannot be resolved. `headers` is name, NUL, value, NUL, and so on, for the
/// CONNECT request; `hashes` is `hash_count` SHA-256 certificate fingerprints that stand in for the trust store.
/// Resolving blocks; everything after happens in `porth_wt_poll`.
export fn porth_wt_connect(host: [*:0]const u8, port: c_int, path: [*:0]const u8, headers: [*]const u8, headers_size: usize, hashes: [*]const u8, hash_count: usize, bidi_streams: c_int, uni_streams: c_int) c_int {
    const handle: usize = for (sessions, 0..) |slot, i| {
        if (slot == null) break i;
    } else return -1;

    var service: [8:0]u8 = @splat(0);
    _ = std.fmt.bufPrint(service[0..7], "{d}", .{port}) catch return -1;
    var hints: sys.netdb.addrinfo = std.mem.zeroes(sys.netdb.addrinfo);
    hints.family = posix.AF.UNSPEC;
    hints.socktype = posix.SOCK.DGRAM;
    var found: ?*sys.netdb.addrinfo = null;
    if (sys.netdb.getaddrinfo(host, &service, &hints, &found) != 0) return -1;
    defer if (found) |list| sys.netdb.freeaddrinfo(list);

    const self = gpa.create(Wt) catch return -1;
    const text = gpa.dupe(u8, headers[0..headers_size]) catch return -1;
    var pairs: std.ArrayList(Header) = .empty;
    var it = std.mem.splitScalar(u8, text, 0);
    while (it.next()) |name| {
        const value = it.next() orelse break;
        if (name.len > 0) pairs.append(gpa, .{ .name = name, .value = value }) catch return -1;
    }
    const pins = gpa.alloc([32]u8, hash_count) catch return -1;
    for (pins, 0..) |*pin, i| @memcpy(pin, hashes[i * 32 ..][0..32]);
    self.* = .{
        .host = gpa.dupe(u8, std.mem.span(host)) catch return -1,
        .path = gpa.dupe(u8, std.mem.span(path)) catch return -1,
        .header_text = text,
        .headers = pairs.toOwnedSlice(gpa) catch return -1,
        .hashes = pins,
        .port = @intCast(port),
        .bidi_streams = @intCast(@max(bidi_streams, 0)),
        .uni_streams = @intCast(@max(uni_streams, 0)),
    };
    var next = found;
    while (next) |info| : (next = info.next) {
        if (self.address_count == max_addresses) break;
        if (describe(&self.addresses[self.address_count], info)) self.address_count += 1;
    }
    sessions[handle] = self;
    _ = self.startNext();
    return @intCast(handle);
}

/// Moves the connection along, then copies the next record into `buffer`: its size, 0 when none waits, or
/// minus the size when `capacity` is too small for it.
export fn porth_wt_poll(handle: c_int, buffer: [*]u8, capacity: usize) c_long {
    const self = wtOf(handle) orelse return 0;
    self.pump();
    const waiting = self.events.items[self.read_at..];
    if (waiting.len < 4) return 0;
    const size: usize = std.mem.readInt(u32, waiting[0..4], .little);
    if (size > capacity) return -@as(c_long, @intCast(size));
    @memcpy(buffer[0..size], waiting[4..][0..size]);
    self.read_at += 4 + size;
    if (self.read_at == self.events.items.len) {
        self.events.clearRetainingCapacity();
        self.read_at = 0;
    }
    return @intCast(size);
}

/// The new stream's id, or -1 when the session cannot open one now.
export fn porth_wt_open(handle: c_int, bidirectional: c_int) f64 {
    const self = wtOf(handle) orelse return -1;
    var session = self.session() orelse return -1;
    const id = (if (bidirectional != 0) session.openBidiStream(self.session_id, null) else session.openUniStream(self.session_id, null)) catch return -1;
    return @floatFromInt(id);
}

/// Bytes taken (fewer than given, or 0, while the peer's flow control has no room), or -1 once the stream is gone.
export fn porth_wt_send(handle: c_int, stream: f64, bytes: [*]const u8, size: usize) c_long {
    const self = wtOf(handle) orelse return -1;
    var session = self.session() orelse return -1;
    const id: u64 = @intFromFloat(stream);
    const room = session.streamSendCapacity(id) orelse return -1;
    const count: usize = @intCast(@min(room, size));
    if (count == 0) return 0;
    session.sendStreamData(id, bytes[0..count]) catch |err| return if (err == error.WtDataLimitReached) 0 else -1;
    return @intCast(count);
}

/// Ends the sending side: 0 a FIN, 1 a reset with `code`. 2 asks the peer to stop sending, with `code`.
export fn porth_wt_end(handle: c_int, stream: f64, how: c_int, code: f64) void {
    const self = wtOf(handle) orelse return;
    var session = self.session() orelse return;
    const id: u64 = @intFromFloat(stream);
    switch (how) {
        0 => session.closeStream(id),
        1 => session.resetStream(id, @intFromFloat(code)),
        else => session.stopSending(id, @intFromFloat(code)),
    }
}

/// 0 when queued, -1 when it does not fit a packet or the queue is full.
export fn porth_wt_datagram(handle: c_int, bytes: [*]const u8, size: usize) c_int {
    const self = wtOf(handle) orelse return -1;
    var session = self.session() orelse return -1;
    session.sendDatagram(self.session_id, bytes[0..size]) catch return -1;
    return 0;
}

/// The largest datagram the path carries, or 0 before the session is ready.
export fn porth_wt_max_datagram(handle: c_int) f64 {
    const self = wtOf(handle) orelse return 0;
    const session = self.session() orelse return 0;
    return @floatFromInt(session.maxDatagramPayloadSize(self.session_id) orelse 0);
}

/// Datagram queue settings: 0 and 1 the incoming and outgoing max age in ms (0 for none), 2 and 3 the
/// incoming and outgoing high water marks.
export fn porth_wt_datagram_option(handle: c_int, which: c_int, value: f64) void {
    const self = wtOf(handle) orelse return;
    var session = self.session() orelse return;
    const age: ?u64 = if (value > 0) @intFromFloat(value) else null;
    switch (which) {
        0 => session.setIncomingDatagramMaxAge(age),
        1 => session.setOutgoingDatagramMaxAge(age),
        2 => session.setIncomingDatagramHighWaterMark(@intFromFloat(@max(value, 1))),
        else => session.setOutgoingDatagramHighWaterMark(@intFromFloat(@max(value, 1))),
    }
}

/// Fills `out` with the connection's counters: bytes sent and received, packets sent, received and lost,
/// smoothed RTT, RTT variation and minimum RTT in ms, datagrams dropped incoming, lost and expired outgoing.
export fn porth_wt_stats(handle: c_int, out: [*]f64) c_int {
    const self = wtOf(handle) orelse return -1;
    const session = self.session() orelse return -1;
    const s = session.getStats();
    const ms = 1.0 / @as(f64, std.time.ns_per_ms);
    out[0] = @floatFromInt(s.bytes_sent);
    out[1] = @floatFromInt(s.bytes_received);
    out[2] = @floatFromInt(s.packets_sent);
    out[3] = @floatFromInt(s.packets_received);
    out[4] = @floatFromInt(s.packets_lost);
    out[5] = @as(f64, @floatFromInt(s.smoothed_rtt_ns)) * ms;
    out[6] = @as(f64, @floatFromInt(s.rtt_variation_ns)) * ms;
    out[7] = @as(f64, @floatFromInt(s.min_rtt_ns)) * ms;
    out[8] = @floatFromInt(s.datagrams_dropped_incoming);
    out[9] = @floatFromInt(s.datagrams_lost_outgoing);
    out[10] = @floatFromInt(s.datagrams_expired_outgoing);
    return 0;
}

/// A stream's counters: written, sent and acknowledged for its sending side (`sending` set), received and read
/// for the other. -1 when the stream is unknown.
export fn porth_wt_stream_stats(handle: c_int, stream: f64, sending: c_int, out: [*]f64) c_int {
    const self = wtOf(handle) orelse return -1;
    const session = self.session() orelse return -1;
    const id: u64 = @intFromFloat(stream);
    if (sending != 0) {
        const s = session.getSendStreamStats(id) orelse return -1;
        out[0] = @floatFromInt(s.bytes_written);
        out[1] = @floatFromInt(s.bytes_sent);
        out[2] = @floatFromInt(s.bytes_acknowledged);
    } else {
        const s = session.getRecvStreamStats(id) orelse return -1;
        out[0] = @floatFromInt(s.bytes_received);
        out[1] = @floatFromInt(s.bytes_read);
    }
    return 0;
}

/// Fills `out` with keying material both ends of the session derive alike from a label and a context of at most
/// 255 bytes each: the page's exportKeyingMaterial. -1 before the session is up and once it is gone.
export fn porth_wt_export(handle: c_int, label: [*]const u8, label_size: usize, context: [*]const u8, context_size: usize, out: [*]u8, size: usize) c_int {
    const self = wtOf(handle) orelse return -1;
    const session = self.session() orelse return -1;
    session.exportKeyingMaterial(self.session_id, label[0..label_size], context[0..context_size], out[0..size]) catch return -1;
    return 0;
}

/// Closes the session with a code and reason. Its end still arrives as a record.
export fn porth_wt_close(handle: c_int, code: f64, reason: [*]const u8, size: usize) void {
    const self = wtOf(handle) orelse return;
    var session = self.session() orelse return;
    session.closeSessionWithError(self.session_id, @intFromFloat(code), reason[0..size]) catch {};
}

/// Frees the handle, closing the connection if it is still open.
export fn porth_wt_destroy(handle: c_int) void {
    const self = wtOf(handle) orelse return;
    sessions[@intCast(handle)] = null;
    self.deinit();
}
