//! gzip, zlib and raw deflate a chunk at a time, for runtime/streams.js's CompressionStream and DecompressionStream.
//! Compressing is the standard library's. Its inflate reads until the end of its input, so the one here is ours: it
//! stops wherever a chunk ends and goes on with the next.

const std = @import("std");
const flate = std.compress.flate;

const gpa = std.heap.c_allocator;
const Container = flate.Container;
const history_len = flate.history_len;

/// A chunk's output is handed over in pieces of about this size.
const piece = 256 * 1024;

/// A canonical Huffman code: short codes by table, longer ones by the range their length has.
const Huffman = struct {
    const fast_bits = 10;
    const Symbol = struct { value: u16, len: u4 };

    /// Symbol and length under every value the next bits can have, a length of 0 for longer codes.
    fast: [1 << fast_bits]Symbol,
    symbols: [288]u16,
    /// By length: the first code, its symbol's place, and the end of the range, the codes' first bit highest.
    first: [16]u32,
    start: [16]u32,
    limit: [16]u32,

    fn build(self: *Huffman, lengths: []const u4, whole: bool) error{Corrupt}!void {
        var count: [16]u32 = @splat(0);
        for (lengths) |len| count[len] += 1;
        count[0] = 0;
        var left: i32 = 1;
        var longest: usize = 0;
        for (1..16) |len| {
            left = left * 2 - @as(i32, @intCast(count[len]));
            if (left < 0) return error.Corrupt;
            if (count[len] != 0) longest = len;
        }
        // as zlib has it: a single code of one bit may leave the other unused
        if (left > 0 and longest != 0 and (whole or longest != 1)) return error.Corrupt;

        var next: [16]u32 = undefined;
        var place: [16]u32 = undefined;
        var code: u32 = 0;
        var at: u32 = 0;
        for (1..16) |len| {
            self.first[len] = code;
            self.start[len] = at;
            next[len] = code;
            place[len] = at;
            code += count[len];
            at += count[len];
            self.limit[len] = code << @intCast(16 - len);
            code <<= 1;
        }
        self.fast = @splat(.{ .value = 0, .len = 0 });
        for (lengths, 0..) |len, value| {
            if (len == 0) continue;
            self.symbols[place[len]] = @intCast(value);
            place[len] += 1;
            if (len <= fast_bits) {
                var i: usize = @bitReverse(@as(u16, @intCast(next[len] << @intCast(16 - @as(u5, len)))));
                while (i < self.fast.len) : (i += @as(usize, 1) << len) self.fast[i] = .{ .value = @intCast(value), .len = len };
            }
            next[len] += 1;
        }
    }

    /// The symbol the bits begin with, null for a code that isn't one.
    inline fn decode(self: *const Huffman, bits: u64) ?Symbol {
        const short = self.fast[@as(usize, @truncate(bits)) & (self.fast.len - 1)];
        if (short.len != 0) return short;
        const code: u32 = @bitReverse(@as(u16, @truncate(bits)));
        for (fast_bits + 1..16) |len| if (code < self.limit[len]) {
            const index = (code >> @intCast(16 - len)) -% self.first[len] +% self.start[len];
            if (index >= self.symbols.len or code >> @intCast(16 - len) < self.first[len]) return null;
            return .{ .value = self.symbols[index], .len = @intCast(len) };
        };
        return null;
    }
};

const length_base = [29]u16{ 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258 };
const length_bits = [29]u6{ 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0 };
const distance_base = [30]u32{ 1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577 };
const distance_bits = [30]u6{ 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13 };
const length_order = [19]u5{ 16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15 };

const Inflate = struct {
    const State = enum { head, extra_size, extra, name, comment, head_check, block, stored_size, stored, sizes, code_lengths, lengths, symbols, check, end };
    /// `more`: the chunk is used up. `full`: a piece of output waits, call again with the rest.
    const Stop = enum { more, full, end };
    const Error = error{ Corrupt, OutOfMemory };

    state: State,
    /// Input read but not used yet, lowest bit first. Bits above `count` may already hold what follows.
    bits: u64 = 0,
    count: u7 = 0,
    input: []const u8 = &.{},
    final: bool = false,
    /// Where in the header, the lengths or the checksum it is, and what it has read of them.
    at: usize = 0,
    flags: u8 = 0,
    value: u64 = 0,
    left: usize = 0,
    head_crc: std.hash.Crc32 = .init(),
    literal_count: usize = 0,
    distance_count: usize = 0,
    code_length_count: usize = 0,
    lengths: [320]u4 = undefined,
    codes: Huffman = undefined,
    literals: Huffman = undefined,
    distances: Huffman = undefined,
    /// The last 32 KB handed over, then what waits from `taken` on.
    out: std.ArrayList(u8) = .empty,
    taken: usize = 0,
    hashed: usize = 0,
    hasher: Container.Hasher,

    fn init(container: Container) Inflate {
        return .{ .state = if (container == .raw) .block else .head, .hasher = .init(container) };
    }

    inline fn refill(self: *Inflate) void {
        if (self.input.len >= 8) {
            self.bits |= std.mem.readInt(u64, self.input[0..8], .little) << @intCast(self.count);
            const n = (63 - self.count) >> 3;
            self.input = self.input[n..];
            self.count += n * 8;
        } else while (self.count < 56 and self.input.len > 0) {
            self.bits |= @as(u64, self.input[0]) << @intCast(self.count);
            self.input = self.input[1..];
            self.count += 8;
        }
    }

    inline fn drop(self: *Inflate, n: u7) void {
        self.bits >>= @intCast(n);
        self.count -= n;
    }

    /// The next `n` bits, at most 32, null when the chunk ends before them.
    fn next(self: *Inflate, n: u6) ?u32 {
        if (self.count < n) self.refill();
        if (self.count < n) return null;
        const got: u32 = @truncate(self.bits & ((@as(u64, 1) << n) - 1));
        self.drop(n);
        return got;
    }

    fn headByte(self: *Inflate) ?u8 {
        const byte: u8 = @intCast(self.next(8) orelse return null);
        self.head_crc.update(&.{byte});
        return byte;
    }

    fn run(self: *Inflate, input: []const u8) Error!Stop {
        self.input = input;
        if (self.taken >= 8 * history_len) {
            const gone = self.taken - history_len;
            const kept = self.out.items.len - gone;
            @memmove(self.out.items[0..kept], self.out.items[gone..]);
            self.out.shrinkRetainingCapacity(kept);
            self.taken -= gone;
            self.hashed -= gone;
        }
        // room for a whole call's output: a piece, a stored block over it, and what the bits still held can make
        try self.out.ensureUnusedCapacity(gpa, piece + 128 * 1024);
        while (true) switch (self.state) {
            .head => {
                const byte = self.headByte() orelse return .more;
                if (self.hasher == .zlib) {
                    if (self.at == 0) {
                        if (byte & 15 != 8 or byte >> 4 > 7) return error.Corrupt;
                        self.value = byte;
                        self.at = 1;
                    } else {
                        // a preset dictionary has nowhere to come from
                        if ((self.value << 8 | byte) % 31 != 0 or byte & 0x20 != 0) return error.Corrupt;
                        self.state = .block;
                    }
                } else {
                    if (self.at == 0 and byte != 0x1f or self.at == 1 and byte != 0x8b or self.at == 2 and byte != 8) return error.Corrupt;
                    if (self.at == 3) {
                        if (byte & 0xe0 != 0) return error.Corrupt;
                        self.flags = byte;
                    }
                    self.at += 1;
                    if (self.at == 10) self.nextOfHead(.extra_size);
                }
            },
            .extra_size => {
                const byte = self.headByte() orelse return .more;
                self.left |= @as(usize, byte) << @intCast(8 * self.at);
                self.at += 1;
                if (self.at == 2) self.state = .extra;
            },
            .extra => {
                if (self.left == 0) {
                    self.nextOfHead(.name);
                    continue;
                }
                _ = self.headByte() orelse return .more;
                self.left -= 1;
            },
            .name, .comment => {
                const byte = self.headByte() orelse return .more;
                if (byte == 0) self.nextOfHead(if (self.state == .name) .comment else .head_check);
            },
            .head_check => {
                const want: u16 = @truncate(self.head_crc.final());
                const got = self.next(16) orelse return .more;
                if (got != want) return error.Corrupt;
                self.state = .block;
            },
            .block => {
                const head = self.next(3) orelse return .more;
                self.final = head & 1 != 0;
                self.at = 0;
                switch (head >> 1) {
                    0 => {
                        self.drop(self.count % 8);
                        self.state = .stored_size;
                    },
                    1 => {
                        const lengths: [288]u4 = @as([144]u4, @splat(8)) ++ @as([112]u4, @splat(9)) ++ @as([24]u4, @splat(7)) ++ @as([8]u4, @splat(8));
                        const distances: [32]u4 = @splat(5);
                        try self.literals.build(&lengths, true);
                        try self.distances.build(&distances, true);
                        self.state = .symbols;
                    },
                    2 => self.state = .sizes,
                    else => return error.Corrupt,
                }
            },
            .stored_size => {
                const sizes = self.next(32) orelse return .more;
                if (sizes & 0xffff != ~sizes >> 16) return error.Corrupt;
                self.left = sizes & 0xffff;
                self.state = .stored;
            },
            .stored => {
                while (self.left > 0 and self.count >= 8) : (self.left -= 1) self.out.appendAssumeCapacity(@intCast(self.next(8).?));
                if (self.left > 0) {
                    self.bits = 0;
                    const n = @min(self.left, self.input.len);
                    self.out.appendSliceAssumeCapacity(self.input[0..n]);
                    self.input = self.input[n..];
                    self.left -= n;
                    if (self.left > 0) return .more;
                }
                self.endOfBlock();
                if (self.waiting() >= piece and self.input.len > 0) return .full;
            },
            .sizes => {
                const sizes = self.next(14) orelse return .more;
                self.literal_count = (sizes & 31) + 257;
                self.distance_count = (sizes >> 5 & 31) + 1;
                self.code_length_count = (sizes >> 10) + 4;
                if (self.literal_count > 286 or self.distance_count > 30) return error.Corrupt;
                self.lengths[0..19].* = @splat(0);
                self.state = .code_lengths;
            },
            .code_lengths => {
                while (self.at < self.code_length_count) : (self.at += 1) self.lengths[length_order[self.at]] = @intCast(self.next(3) orelse return .more);
                try self.codes.build(self.lengths[0..19], true);
                self.at = 0;
                self.state = .lengths;
            },
            .lengths => {
                const all = self.literal_count + self.distance_count;
                while (self.at < all) {
                    self.refill();
                    const symbol = self.codes.decode(self.bits) orelse return if (self.count < 15) .more else error.Corrupt;
                    const extra: u6 = switch (symbol.value) {
                        16 => 2,
                        17 => 3,
                        18 => 7,
                        else => 0,
                    };
                    if (symbol.len + @as(u7, extra) > self.count) return .more;
                    self.drop(symbol.len);
                    if (symbol.value < 16) {
                        self.lengths[self.at] = @intCast(symbol.value);
                        self.at += 1;
                        continue;
                    }
                    if (symbol.value == 16 and self.at == 0) return error.Corrupt;
                    const len: u4 = if (symbol.value == 16) self.lengths[self.at - 1] else 0;
                    const n = self.next(extra).? + @as(usize, if (symbol.value == 18) 11 else 3);
                    if (self.at + n > all) return error.Corrupt;
                    @memset(self.lengths[self.at..][0..n], len);
                    self.at += n;
                }
                // a block without an end
                if (self.lengths[256] == 0) return error.Corrupt;
                try self.literals.build(self.lengths[0..self.literal_count], false);
                try self.distances.build(self.lengths[self.literal_count..all], false);
                self.state = .symbols;
            },
            .symbols => if (try self.symbolsOfBlock()) |stop| return stop,
            .check => {
                const size: usize = switch (self.hasher) {
                    .raw => 0,
                    .zlib => 4,
                    .gzip => 8,
                };
                while (self.at < size) : (self.at += 1) self.value |= @as(u64, self.next(8) orelse return .more) << @intCast(8 * self.at);
                self.state = .end;
                self.hash();
                switch (self.hasher) {
                    .raw => {},
                    .zlib => |sum| if (@byteSwap(@as(u32, @truncate(self.value))) != sum.adler) return error.Corrupt,
                    .gzip => |*sum| if (@as(u32, @truncate(self.value)) != sum.crc.final() or self.value >> 32 != sum.count) return error.Corrupt,
                }
            },
            .end => return .end,
        };
    }

    /// The first part of a gzip header from `state` on that the flags say is there.
    fn nextOfHead(self: *Inflate, state: State) void {
        self.at = 0;
        self.state = state;
        if (self.state == .extra_size and self.flags & 4 == 0) self.state = .name;
        if (self.state == .name and self.flags & 8 == 0) self.state = .comment;
        if (self.state == .comment and self.flags & 16 == 0) self.state = .head_check;
        if (self.state == .head_check and self.flags & 2 == 0) self.state = .block;
    }

    fn endOfBlock(self: *Inflate) void {
        self.state = if (self.final) .check else .block;
        if (!self.final) return;
        self.drop(self.count % 8);
        self.at = 0;
        self.value = 0;
    }

    fn symbolsOfBlock(self: *Inflate) error{Corrupt}!?Stop {
        while (true) {
            if (self.waiting() >= piece and self.input.len > 0) return .full;
            self.refill();
            // a literal, or a length and its distance, take 48 bits at most: the bits held are always enough
            const literal = self.literals.decode(self.bits) orelse return if (self.count < 15) .more else error.Corrupt;
            if (literal.len > self.count) return .more;
            if (literal.value < 256) {
                self.drop(literal.len);
                self.out.appendAssumeCapacity(@intCast(literal.value));
                continue;
            }
            if (literal.value == 256) {
                self.drop(literal.len);
                self.endOfBlock();
                return null;
            }
            if (literal.value - 257 >= length_base.len) return error.Corrupt;
            const l = literal.value - 257;
            var used: u7 = literal.len;
            const len: usize = length_base[l] + @as(usize, @truncate(self.bits >> @intCast(used) & (@as(u64, 1) << length_bits[l]) - 1));
            used += length_bits[l];
            const distance = self.distances.decode(self.bits >> @intCast(used)) orelse return if (self.count < used + 15) .more else error.Corrupt;
            used += distance.len;
            if (used > self.count) return .more;
            if (distance.value >= distance_base.len) return error.Corrupt;
            const back: usize = distance_base[distance.value] + @as(usize, @truncate(self.bits >> @intCast(used) & (@as(u64, 1) << distance_bits[distance.value]) - 1));
            used += distance_bits[distance.value];
            if (used > self.count) return .more;
            const from = self.out.items.len;
            if (back > from) return error.Corrupt;
            self.drop(used);
            const to = self.out.addManyAsSliceAssumeCapacity(len);
            if (back >= len) @memcpy(to, self.out.items[from - back ..][0..len]) else for (to, from - back..) |*x, i| x.* = self.out.items[i];
        }
    }

    fn waiting(self: *const Inflate) usize {
        return self.out.items.len - self.taken;
    }

    fn hash(self: *Inflate) void {
        self.hasher.update(self.out.items[self.hashed..]);
        self.hashed = self.out.items.len;
    }

    fn take(self: *Inflate, to: [*]u8) void {
        self.hash();
        const got = self.out.items[self.taken..];
        @memcpy(to[0..got.len], got);
        self.taken = self.out.items.len;
    }
};

const Deflate = struct {
    out: std.Io.Writer.Allocating,
    window: [flate.max_window_len]u8,
    compress: flate.Compress,
};

const Stream = union(enum) { inflate: Inflate, deflate: Deflate };

var streams: std.ArrayList(?*Stream) = .empty;

fn open(container: Container, inflating: bool) !c_int {
    const s = try gpa.create(Stream);
    errdefer gpa.destroy(s);
    if (inflating) s.* = .{ .inflate = .init(container) } else {
        s.* = .{ .deflate = .{ .out = try .initCapacity(gpa, 4096), .window = undefined, .compress = undefined } };
        const d = &s.deflate;
        errdefer d.out.deinit();
        // it keeps the addresses of both
        d.compress = try .init(&d.out.writer, &d.window, container, .default);
    }
    for (streams.items, 0..) |*slot, i| if (slot.* == null) {
        slot.* = s;
        return @intCast(i);
    };
    try streams.append(gpa, s);
    return @intCast(streams.items.len - 1);
}

/// format: 0 raw deflate, 1 zlib, 2 gzip. A handle, -1 without memory.
export fn porth_flate_open(format: c_int, inflating: c_int) c_int {
    return open(switch (format) {
        0 => .raw,
        1 => .zlib,
        else => .gzip,
    }, inflating != 0) catch -1;
}

/// How many of the bytes were used: not all when output waits to be taken first, or the compressed data ended before
/// them. -1 when they aren't valid.
export fn porth_flate_write(handle: c_int, bytes: [*]const u8, size: usize) c_long {
    switch (streams.items[@intCast(handle)].?.*) {
        .inflate => |*s| {
            const stop = s.run(bytes[0..size]) catch return -1;
            var left = s.input.len;
            if (stop == .end) {
                left += s.count / 8;
                s.count = 0;
                s.bits = 0;
            }
            return @intCast(size - left);
        },
        .deflate => |*s| {
            const n = @min(size, 4 * piece);
            s.compress.writer.writeAll(bytes[0..n]) catch return -1;
            return @intCast(n);
        },
    }
}

/// No more input: 0, or -1 when the compressed data isn't whole.
export fn porth_flate_finish(handle: c_int) c_int {
    switch (streams.items[@intCast(handle)].?.*) {
        .inflate => |*s| return if ((s.run(&.{}) catch return -1) == .end) 0 else -1,
        .deflate => |*s| s.compress.finish() catch return -1,
    }
    return 0;
}

/// How many bytes of output wait for `porth_flate_take`, which moves them all.
export fn porth_flate_waiting(handle: c_int) usize {
    return switch (streams.items[@intCast(handle)].?.*) {
        .inflate => |*s| s.waiting(),
        .deflate => |*s| s.out.written().len,
    };
}

export fn porth_flate_take(handle: c_int, to: [*]u8) void {
    switch (streams.items[@intCast(handle)].?.*) {
        .inflate => |*s| s.take(to),
        .deflate => |*s| {
            @memcpy(to[0..s.out.written().len], s.out.written());
            s.out.clearRetainingCapacity();
        },
    }
}

export fn porth_flate_close(handle: c_int) void {
    const slot = &streams.items[@intCast(handle)];
    const s = slot.* orelse return;
    switch (s.*) {
        .inflate => |*x| x.out.deinit(gpa),
        .deflate => |*x| x.out.deinit(),
    }
    gpa.destroy(s);
    slot.* = null;
}

fn inflated(container: Container, bytes: []const u8, chunk: usize, to: *std.ArrayList(u8)) !void {
    var s: Inflate = .init(container);
    defer s.out.deinit(gpa);
    var at: usize = 0;
    while (at < bytes.len) {
        const part = bytes[at..@min(bytes.len, at + chunk)];
        const stop = try s.run(part);
        at += part.len - s.input.len;
        const n = s.waiting();
        s.take((try to.addManyAsSlice(std.testing.allocator, n)).ptr);
        if (stop == .end) {
            if (s.input.len > 0 or s.count >= 8) return error.Trailing;
            break;
        }
    }
    if (try s.run(&.{}) != .end) return error.Truncated;
}

test "what the standard library packs comes back, in chunks of any size" {
    const a = std.testing.allocator;
    var random: std.Random.DefaultPrng = .init(7);
    const r = random.random();
    for (0..60) |round| {
        const size = r.uintLessThan(usize, if (round % 10 == 0) 900_000 else 20_000);
        const data = try a.alloc(u8, size);
        defer a.free(data);
        // noise, runs, and copies of what came before, near and far
        var i: usize = 0;
        while (i < size) {
            const n = @min(size - i, 1 + r.uintLessThan(usize, 600));
            switch (r.uintLessThan(u8, 4)) {
                0 => r.bytes(data[i..][0..n]),
                1 => @memset(data[i..][0..n], r.int(u8)),
                2 => for (data[i..][0..n]) |*x| {
                    x.* = 'a' + r.uintLessThan(u8, 6);
                },
                else => if (i > 0) {
                    const back = 1 + r.uintLessThan(usize, @min(i, 40_000));
                    for (i..i + n) |k| data[k] = data[k - back];
                },
            }
            i += n;
        }
        for (Container.list) |container| for ([_]flate.Compress.Options{ .fastest, .default }) |level| {
            var out: std.Io.Writer.Allocating = try .initCapacity(a, 64);
            defer out.deinit();
            const window = try a.alloc(u8, flate.max_window_len);
            defer a.free(window);
            const c = try a.create(flate.Compress);
            defer a.destroy(c);
            c.* = try .init(&out.writer, window, container, level);
            try c.writer.writeAll(data);
            try c.finish();
            for ([_]usize{ 1, 7, 1000, 1 << 30 }) |chunk| {
                if (chunk == 1 and size > 20_000) continue;
                var got: std.ArrayList(u8) = .empty;
                defer got.deinit(a);
                try inflated(container, out.written(), chunk, &got);
                try std.testing.expectEqualSlices(u8, data, got.items);
                got.clearRetainingCapacity();
                if (container != .raw) {
                    // one byte less, one more, one changed
                    try std.testing.expectError(error.Truncated, inflated(container, out.written()[0 .. out.written().len - 1], chunk, &got));
                    const longer = try std.mem.concat(a, u8, &.{ out.written(), "x" });
                    defer a.free(longer);
                    got.clearRetainingCapacity();
                    if (inflated(container, longer, chunk, &got)) |_| {
                        // the byte came in a chunk of its own
                        try std.testing.expect(chunk == 1 or longer.len % chunk == 1);
                    } else |e| try std.testing.expectEqual(error.Trailing, e);
                    const k = out.written().len - 1 - r.uintLessThan(usize, 4);
                    out.written()[k] ^= 1;
                    defer out.written()[k] ^= 1;
                    got.clearRetainingCapacity();
                    try std.testing.expectError(error.Corrupt, inflated(container, out.written(), chunk, &got));
                }
            }
        };
    }
}
