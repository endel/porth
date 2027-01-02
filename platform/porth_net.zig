//! Non-blocking TCP for the runtime's fetch and WebSocket, under TLS for https: and wss:.
//! The sockets and the TLS 1.3 client are quic-zig's; this is the table of connections the runtime polls by handle.

const std = @import("std");
const builtin = @import("builtin");
const quic = @import("quic");
const sys = quic.sys;
const tls_client = quic.tls_client;
const posix = std.posix;

comptime {
    _ = @import("porth_wt.zig"); // its exports ride in this object
    _ = @import("porth_flate.zig");
}

const gpa = std.heap.c_allocator;
const max_sockets = 64;
const max_addresses = 8;

const Address = struct { storage: posix.sockaddr.storage, len: sys.socklen_t };

const Socket = struct {
    fd: ?sys.socket_t = null,
    /// Every address the host resolved to, tried in order.
    addresses: [max_addresses]Address = undefined,
    address_count: usize = 0,
    next_address: usize = 0,
    /// Connects in flight, one per address tried so far. The first to connect becomes `fd`.
    attempts: [max_addresses]sys.socket_t = undefined,
    attempt_count: usize = 0,
    last_dial: i64 = 0,
    connected: bool = false,
    failed: bool = false,
    /// Owned: under TLS, the SNI and the name the certificate must match.
    host: [:0]u8,
    port: u16,
    tls_config: tls_client.Config = .{}, // `tls` points here, so a Socket never moves
    tls: ?tls_client.Conn = null,
    secure: bool,

    /// Starts connecting to the next address that will have it. False when none is left.
    fn dial(self: *Socket) bool {
        while (self.next_address < self.address_count) {
            const address = &self.addresses[self.next_address];
            self.next_address += 1;
            const fd = sys.tcpSocket(address.storage.family) catch continue;
            const one: c_int = 1;
            if (builtin.os.tag != .windows and @hasDecl(std.c.SO, "NOSIGPIPE")) sys.setsockopt(fd, posix.SOL.SOCKET, std.c.SO.NOSIGPIPE, std.mem.asBytes(&one)) catch {};
            sys.setsockopt(fd, posix.IPPROTO.TCP, posix.TCP.NODELAY, std.mem.asBytes(&one)) catch {};
            if (sys.connect(fd, @ptrCast(&address.storage), address.len)) {
                self.attempts[self.attempt_count] = fd;
                self.attempt_count += 1;
                self.last_dial = sys.nanoTimestamp();
                return true;
            }
            sys.close(fd);
        }
        return false;
    }

    /// Whether an attempt has connected. A refusal moves on at once, and so does an address that hasn't answered
    /// in a while (an IPv6 route that leads nowhere), its attempt left running beside the next: localhost may be
    /// ::1 or 127.0.0.1, and a host's first address isn't always its reachable one.
    fn connect(self: *Socket) bool {
        var i: usize = 0;
        while (i < self.attempt_count) {
            const fd = self.attempts[i];
            switch (sys.connectState(fd)) {
                .pending => i += 1,
                .failed => {
                    sys.close(fd);
                    self.attempt_count -= 1;
                    self.attempts[i] = self.attempts[self.attempt_count];
                },
                .connected => {
                    for (self.attempts[0..self.attempt_count]) |other| if (other != fd) sys.close(other);
                    self.attempt_count = 0;
                    self.fd = fd;
                    return true;
                },
            }
        }
        const stagger_ns = 250 * std.time.ns_per_ms;
        if (self.attempt_count == 0 or sys.nanoTimestamp() - self.last_dial > stagger_ns) {
            if (!self.dial() and self.attempt_count == 0) self.failed = true;
        }
        return false;
    }

    fn fail(self: *Socket, comptime what: []const u8, err: anyerror) void {
        std.debug.print("porth: {s}:{d} " ++ what ++ ": {s}\n", .{ self.host, self.port, @errorName(err) });
        self.failed = true;
    }

    /// Finishes the TCP connect, then moves what TLS has to send and receive. Never blocks.
    fn pump(self: *Socket) void {
        if (self.failed) return;
        if (!self.connected) {
            if (!self.connect()) return;
            self.connected = true;
            if (self.secure) self.tls = tls_client.Conn.init(gpa, &self.tls_config) catch |err| return self.fail("tls", err);
        }
        const fd = self.fd orelse return;
        const t = if (self.tls) |*t| t else return;
        self.flush(t);
        var buf: [16 * 1024]u8 = undefined;
        // bounded, so one busy socket can't hold the frame
        for (0..64) |_| {
            const len = sys.recvfrom(fd, &buf, 0, null, null) catch |err| {
                if (err != error.WouldBlock) self.failed = true;
                break;
            };
            if (len == 0) {
                // what was already decrypted is still read before the close is reported
                self.failed = true;
                break;
            }
            t.feed(buf[0..len]) catch |err| {
                self.flush(t); // the alert
                if (t.peerAlert()) |alert| std.debug.print("porth: {s}:{d} tls: the server answered with the alert {s}\n", .{ self.host, self.port, @tagName(alert) });
                return self.fail("tls", err);
            };
        }
        self.flush(t);
    }

    fn flush(self: *Socket, t: *tls_client.Conn) void {
        const fd = self.fd orelse return;
        const flags: c_int = if (builtin.os.tag == .linux) posix.MSG.NOSIGNAL else 0;
        while (true) {
            const out = t.pendingOutput();
            if (out.len == 0) return;
            const rc = sys.send(fd, out, flags);
            if (rc < 0) {
                if (!sys.wouldBlock()) self.failed = true;
                return;
            }
            t.consumeOutput(@intCast(rc));
        }
    }

    fn deinit(self: *Socket) void {
        if (self.tls) |*t| {
            t.close();
            self.flush(t);
            t.deinit();
        }
        if (self.fd) |fd| sys.close(fd);
        for (self.attempts[0..self.attempt_count]) |fd| sys.close(fd);
        gpa.free(self.host);
        gpa.destroy(self);
    }
};

var sockets: [max_sockets]?*Socket = @splat(null);

fn socketOf(handle: c_int) ?*Socket {
    if (handle < 0 or handle >= max_sockets) return null;
    return sockets[@intCast(handle)];
}

/// A handle, or -1 when the host cannot be resolved or no address takes the connection.
/// Resolving blocks; connecting and the TLS handshake don't.
export fn porth_tcp_connect(host: [*:0]const u8, port: c_int, secure: c_int) c_int {
    const handle: usize = for (sockets, 0..) |slot, i| {
        if (slot == null) break i;
    } else return -1;

    var service: [8:0]u8 = @splat(0);
    _ = std.fmt.bufPrint(service[0..7], "{d}", .{port}) catch return -1;
    var hints: sys.netdb.addrinfo = std.mem.zeroes(sys.netdb.addrinfo);
    hints.family = posix.AF.UNSPEC;
    hints.socktype = posix.SOCK.STREAM;
    var found: ?*sys.netdb.addrinfo = null;
    if (sys.netdb.getaddrinfo(host, &service, &hints, &found) != 0) return -1;
    defer if (found) |list| sys.netdb.freeaddrinfo(list);

    const self = gpa.create(Socket) catch return -1;
    self.* = .{ .host = gpa.dupeSentinel(u8, std.mem.span(host), 0) catch {
        gpa.destroy(self);
        return -1;
    }, .port = @intCast(port), .secure = secure != 0 };
    var it = found;
    while (it) |info| : (it = info.next) {
        const addr = info.addr orelse continue;
        if (self.address_count == max_addresses) break;
        const len = @min(@as(usize, @intCast(info.addrlen)), @sizeOf(posix.sockaddr.storage));
        const address = &self.addresses[self.address_count];
        address.* = .{ .storage = std.mem.zeroes(posix.sockaddr.storage), .len = @intCast(len) };
        @memcpy(std.mem.asBytes(&address.storage)[0..len], @as([*]const u8, @ptrCast(addr))[0..len]);
        self.address_count += 1;
    }
    // PORTH_TLS_INSECURE=1 accepts any certificate: a development server's self-signed one
    self.tls_config = .{ .server_name = self.host, .alpn = &.{"http/1.1"}, .skip_cert_verify = sys.getenv("PORTH_TLS_INSECURE") != null };
    if (!self.dial()) {
        self.deinit();
        return -1;
    }
    sockets[handle] = self;
    return @intCast(handle);
}

/// 0 while connecting or in the TLS handshake, 1 once bytes flow, -1 after an error or close.
export fn porth_tcp_state(handle: c_int) c_int {
    const self = socketOf(handle) orelse return -1;
    self.pump();
    if (self.failed) return -1;
    if (!self.connected) return 0;
    if (self.tls) |*t| return if (t.handshakeComplete()) 1 else 0;
    return 1;
}

/// Bytes accepted (possibly fewer than given, 0 while connecting or when the socket is full), or -1 on error.
export fn porth_tcp_send(handle: c_int, bytes: [*]const u8, size: usize) c_long {
    const self = socketOf(handle) orelse return -1;
    self.pump();
    if (self.failed) return -1;
    if (!self.connected) return 0;
    if (self.tls) |*t| {
        // held until the handshake completes, then sent with what follows
        t.write(bytes[0..size]) catch |err| {
            self.fail("tls", err);
            return -1;
        };
        self.flush(t);
        return @intCast(size);
    }
    const flags: c_int = if (builtin.os.tag == .linux) posix.MSG.NOSIGNAL else 0;
    const rc = sys.send(self.fd.?, bytes[0..size], flags);
    if (rc >= 0) return @intCast(rc);
    if (sys.wouldBlock()) return 0;
    self.failed = true;
    return -1;
}

/// Bytes read, 0 when none are waiting, or -1 once the peer closed or the connection failed.
export fn porth_tcp_recv(handle: c_int, buffer: [*]u8, capacity: usize) c_long {
    const self = socketOf(handle) orelse return -1;
    self.pump();
    if (self.tls) |*t| {
        const n = t.read(buffer[0..capacity]);
        if (n > 0) return @intCast(n);
        return if (self.failed or t.peerClosed()) -1 else 0;
    }
    if (self.failed) return -1;
    if (!self.connected) return 0;
    const n = sys.recvfrom(self.fd.?, buffer[0..capacity], 0, null, null) catch |err| {
        if (err == error.WouldBlock) return 0;
        self.failed = true;
        return -1;
    };
    if (n > 0) return @intCast(n);
    self.failed = true;
    return -1;
}

export fn porth_tcp_close(handle: c_int) void {
    const self = socketOf(handle) orelse return;
    sockets[@intCast(handle)] = null;
    self.deinit();
}
