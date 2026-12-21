// what TJ's output calls: reads and writes of porffor's objects and arrays at known places
#define TJ_LIKELY(x) __builtin_expect(!!(x), 1)
// a value check (not a bound): TJ_PROVED believes them all, to measure what kinds tracked by porffor could save
#if defined(TJ_PROVED) || defined(TJ_PROVED_J)
#define TJ_CK(x) 1
#endif
#ifdef TJ_PROVED
#ifndef TJ_CK
#define TJ_CK(x) 1
#endif
#ifndef TJ_TRUST
#define TJ_TRUST
#endif
#endif
#ifndef TJ_CK
#define TJ_CK(x) TJ_LIKELY(x)
#endif
// sizing only: TJ_PROVED_F field type checks, TJ_PROVED_V shape validators
#if defined(TJ_PROVED) || defined(TJ_PROVED_F)
#define TJ_CKF(x) 1
#else
#define TJ_CKF(x) TJ_LIKELY(x)
#endif
#if defined(TJ_PROVED) || defined(TJ_PROVED_F) || defined(TJ_PROVED_FK)
#define TJ_CKFK(x) 1
#else
#define TJ_CKFK(x) TJ_LIKELY(x)
#endif
#if defined(TJ_PROVED) || defined(TJ_PROVED_F) || defined(TJ_PROVED_FO)
#define TJ_CKFO(x) 1
#else
#define TJ_CKFO(x) TJ_LIKELY(x)
#endif
#if defined(TJ_PROVED) || defined(TJ_PROVED_V)
#define TJ_CKV(x) 1
#else
#define TJ_CKV(x) TJ_LIKELY(x)
#endif
#if defined(TJ_PROVED) || defined(TJ_PROVED_E)
#define TJ_CKE(x) 1
#else
#define TJ_CKE(x) TJ_LIKELY(x)
#endif
// an assumption inference made did not hold (or JavaScript would throw here): no way back yet
__attribute__((noinline, noreturn, cold)) static void tj_fail_at(int why, int line) { fprintf(stderr, "tj: assumption failed (%d) at line %d\n", why, line); abort(); }
#define tj_fail(why) tj_fail_at(why, __LINE__)
// TJ_STATS: an entry turned away (arguments not what training saw), its first few printed
#ifdef TJ_STATS
static void TJ_MISS(const char *fn, int n, const jsval *a) { static int seen = 0; if (seen++ > 400) return; fprintf(stderr, "tj miss %s:", fn); for (int i = 0; i < n; i++) fprintf(stderr, " %d", (int)a[i].type); fprintf(stderr, "\n"); }
#else
#define TJ_MISS(fn, n, a) ((void)0)
#endif
// an array's entries (TJ_ENT_ASSUME: right after the header, a bound only: wrong once an array grew)
#ifdef TJ_ENT_ASSUME
#define tj_ent(a) ((a) + 16u)
#else
#define tj_ent(a) (*(u32*)(MEM + (a) + 4))
#endif
// porffor's +0 in an array: boxed (a hole is all zero bits), or with PORF_HOLE_NAN its own bits (a hole boxed apart)
#ifdef PORF_HOLE_NAN
#define TJ_ZERO 0ull
#define TJ_ISNUM(b) ((b) < JV_PATTERN)
#else
#define TJ_ZERO JV_ZERO_BITS
#define TJ_ISNUM(b) ((b) - 1u < JV_PATTERN - 1u)
#endif
// a shape check's slow path: pure unless TJ_NOPURESLOW (its writes are its cache's alone); a check whose result
// is unused kept by tj_keep, which a pure call's removal would otherwise take with it
#ifdef TJ_NOPURESLOW
#define TJ_SLOWATTR __attribute__((noinline, cold))
#else
#define TJ_SLOWATTR __attribute__((noinline, cold, pure))
#endif
static inline void tj_keep(u32 v) { __asm__ volatile("" :: "r"(v)); }
// a values block: groups of 8 type bytes then 8 values
static inline u32 tj_slotv(u32 k) { return 8 + 8 * k + ((k >> 3) << 3); }
static inline u32 tj_slott(u32 k) { return k + ((k >> 3) << 6); }
#ifdef TJ_VALS_ASSUME
static inline u32 tj_vals(u32 o) { return o + 16; } // bound only: assumes no object grew
#elif !defined(TJ_VALS16)
static inline u32 tj_vals(u32 o) { return *(u32*)(MEM + o + 12); }
#else
// the values block where porffor puts it (right after the header) unless the object grew: a branch, not a select,
// so field loads need not wait for the pointer's load
__attribute__((noinline, pure, cold)) static u32 tj_vals_moved(u32 o) { return *(u32*)(MEM + o + 12); }
static inline u32 tj_vals(u32 o) { if (__builtin_expect(*(u32*)(MEM + o + 12) != o + 16, 0)) return tj_vals_moved(o); return o + 16; }
#endif
// a field's type byte checked against what was seen (TJ_TRUST: believed, for measuring what the checks cost)
#ifdef TJ_TRUST
#define TJ_FTYPE(o, k, t) 1
#else
#define TJ_FTYPE(o, k, t) (*(u8*)(MEM + tj_vals(o) + tj_slott(k)) == (t))
#endif
// a reference held in a slot as a double: its bits decoded with integer ops, not fcvtzu, whose trip through the FP
// unit sits on every pointer chase (an exact integer below 2^32; 0 decodes wrongly, so callers test the bits)
static inline u64 tj_fbits(u32 o, u32 k) { return *(u64*)(MEM + tj_vals(o) + tj_slotv(k)); }
#ifdef TJ_FCVT
static inline u32 tj_dref(u64 b) { f64 d; __builtin_memcpy(&d, &b, 8); return (u32)d; }
#else
#ifdef TJ_DREF_COUNT
static unsigned long long tj_drefn, tj_enumn;
static void tj_dref_report(void) { fprintf(stderr, "drefs %llu enum %llu\n", tj_drefn, tj_enumn); }
__attribute__((constructor)) static void tj_dref_reg(void) { atexit(tj_dref_report); }
#define TJ_DREF_TICK() (tj_drefn++)
#define TJ_ENUM_TICK() (tj_enumn++)
#else
#define TJ_DREF_TICK() ((void)0)
#define TJ_ENUM_TICK() ((void)0)
#endif
#ifdef PORF_HEAP_HIGH
// the heap from 2^30: an address in [2^30, 2^31) as a double is 0x41D << 52 | (p - 2^30) << 22, and the exponent's
// low bits land on bits 30-31 of the shift as 01, so the shift alone is the address; static data decodes out of line
__attribute__((noinline, cold, const)) static u32 tj_dref_low(u64 b) { return (u32)(((b & 0xFFFFFFFFFFFFFull) | (1ull << 52)) >> ((1075u - (u32)(b >> 52)) & 63)); }
#ifdef TJ_HIGH_TRUST
static inline u32 tj_dref(u64 b) { TJ_DREF_TICK(); return (u32)(b >> 22); }
#else
static inline u32 tj_dref(u64 b) { TJ_DREF_TICK(); return TJ_LIKELY((b >> 52) == 0x41Du) ? (u32)(b >> 22) : tj_dref_low(b); }
#endif
#else
static inline u32 tj_dref(u64 b) { TJ_DREF_TICK(); return (u32)(((b & 0xFFFFFFFFFFFFFull) | (1ull << 52)) >> ((1075u - (u32)(b >> 52)) & 63)); }
#endif
#endif
static inline f64 tj_fnum(u32 o, u32 k) { if (!TJ_LIKELY(TJ_FTYPE(o, k, 1))) tj_fail(11); return *(f64*)(MEM + tj_vals(o) + tj_slotv(k)); }
static inline u32 tj_fref(u32 o, u32 k) { if (!TJ_LIKELY(TJ_FTYPE(o, k, 7) || TJ_FTYPE(o, k, 72))) tj_fail(12); const u64 b = tj_fbits(o, k); return b ? tj_dref(b) : 0u; }
// an object or null/undefined: 0 for either
// a nullable reference: 0 null, 1 undefined (never an object's address), else the object
static inline u32 tj_fnref(u32 o, u32 k) { const u8 t = *(u8*)(MEM + tj_vals(o) + tj_slott(k)); if (t == 7) { const u64 b = tj_fbits(o, k); return b ? tj_dref(b) : 0u; } if (!TJ_LIKELY(t == 0)) tj_fail(13); return 1u; }
static inline jsval tj_box_nobj(u32 v) { return v == 1u ? JV_UNDEFINED : porf_box((f64)v, 7); }
static inline int tj_looseq(u32 a, u32 b) { return a == b || (a <= 1u && b <= 1u); }
static inline int tj_fbool(u32 o, u32 k) { if (!TJ_LIKELY(TJ_FTYPE(o, k, 2))) tj_fail(14); return *(f64*)(MEM + tj_vals(o) + tj_slotv(k)) != 0.0; }
static inline u32 tj_nn(u32 o) { if (!TJ_CK(o > 1u)) tj_fail(10); return o; }
// a field that only ever holds numbers keeps its type byte
// a number stored: its type byte with it, written as a byte that aliases only its own kind
// field type facts: a group's type bytes (slots 8g..8g+7 lie together) compared at once; reads under them load only the value
static inline void tj_ftk(u32 o, u32 g, u64 mask, u64 want) { if (!TJ_CKFK((*(u64*)(MEM + tj_vals(o) + 72u * g) & mask) == want)) tj_fail(9); }
static inline void tj_ftk4(u32 o, u32 off, u32 mask, u32 want) { if (!TJ_CKFK((*(u32*)(MEM + tj_vals(o) + off) & mask) == want)) tj_fail(9); }
static inline f64 tj_fnum_n(u32 o, u32 k) { return *(f64*)(MEM + tj_vals(o) + tj_slotv(k)); }
static inline int tj_fbool_n(u32 o, u32 k) { return *(f64*)(MEM + tj_vals(o) + tj_slotv(k)) != 0.0; }
static inline u32 tj_frefa_n(u32 o, u32 k) { return tj_dref(tj_fbits(o, k)); }
static inline u32 tj_frefo_n(u32 o, u32 k) { const u64 b = tj_fbits(o, k); if (!TJ_CKFO(b != 0u)) tj_fail(16); return tj_dref(b); }
#ifdef TJ_OBJS
static inline void tj_onote(u32 o, u32 k, u32 r);
#define TJ_ONOTE(o, k, r, t) do { if ((t) == 7) tj_onote(o, k, r); } while (0)
#else
#define TJ_ONOTE(o, k, r, t) ((void)0)
#endif
// TJ_KINDS: a typed store that changes a slot's type marks the shape's kinds, as porffor's own stores do
#ifdef TJ_KINDS
extern i32 shapeKinds, shapeKindsCap;
__attribute__((noinline, cold)) static void tj_kmark(u32 o, u32 k, u8 t) {
  const u32 sh = *(u16*)(MEM + o + 6);
  if (sh < 4u || k >= 63u) return;
  if (!shapeKinds || sh >= (u32)shapeKindsCap) tj_fail(47);
  u64 *p = (u64*)(MEM + (u32)shapeKinds + 16u * sh);
  if (t != 1) p[0] |= 1ull << k;
  if (t != 72) p[1] |= 1ull << k;
}
#define TJ_KMARK(o, vs, k, t) do { if (*(u8*)(MEM + (vs) + tj_slott(k)) != (u8)(t)) tj_kmark(o, k, t); } while (0)
#else
#define TJ_KMARK(o, vs, k, t) ((void)0)
#endif
static inline f64 tj_setnum(u32 o, u32 k, f64 v) { const u32 vs = tj_vals(o); TJ_KMARK(o, vs, k, 1); *(f64*)(MEM + vs + tj_slotv(k)) = v; *(porf_tb8*)(MEM + vs + tj_slott(k)) = (porf_tb8)1; return v; }
// jsvals of porffor's (globals, call results) as a representation
static inline f64 tj_jnum(jsval v) { if (!TJ_CK(v.type == 1)) tj_fail(20); return v.val; }
static inline int tj_jbool(jsval v) { if (!TJ_CK(v.type == 2)) tj_fail(21); return (int)v.val; }
static inline u32 tj_jobj(jsval v) { if (!TJ_CK(v.type == 7 && (u32)v.val != 0u)) tj_fail(22); return (u32)v.val; }
// a Float64Array: [length i32 (-1: a resizable buffer's view)][data u32]
static inline u32 tj_jf64a(jsval v) { if (!TJ_CK(v.type == 90)) tj_fail(24); return (u32)v.val; }
static inline u32 tj_tlen(u32 t) { const i32 n = *(i32*)(MEM + t); if (!TJ_LIKELY(n >= 0)) tj_fail(25); return (u32)n; }
static inline f64 tj_tf64(u32 t, u32 i) { if (!TJ_LIKELY((i64)i < (i64)*(i32*)(MEM + t))) tj_fail(26); return *(f64*)(MEM + *(u32*)(MEM + t + 4) + 8ull * i); }
static inline f64 tj_settf64(u32 t, u32 i, f64 v) { if (!TJ_LIKELY((i64)i < (i64)*(i32*)(MEM + t))) tj_fail(26); *(f64*)(MEM + *(u32*)(MEM + t + 4) + 8ull * i) = v; return v; }
static inline u32 tj_jarr(jsval v) { if (!TJ_CK(v.type == 72)) tj_fail(23); return (u32)v.val; }
static inline u32 tj_jnobj(jsval v) { if (v.type == 7) return (u32)v.val; if (!TJ_CK(v.type == 0)) tj_fail(24); return 1u; }
// ToInt32: modular for any finite double
static inline i32 tj_i32(f64 d) { i32 k = (i32)d; if (TJ_LIKELY((f64)k == d)) return k; if (!(d == d) || d - d != 0.0) return 0; f64 m = fmod(trunc(d), 4294967296.0); if (m < 0) m += 4294967296.0; return (i32)(u32)m; }
// a switch's integer: what no integer case matches for a fraction or NaN
static inline i32 tj_swint(f64 d) { i32 k = (i32)d; return (f64)k == d && k != INT32_MIN ? k : INT32_MIN; }
static inline int tj_setbool(u32 o, u32 k, int v) { const u32 vs = tj_vals(o); TJ_KMARK(o, vs, k, 2); *(f64*)(MEM + vs + tj_slotv(k)) = v ? 1.0 : 0.0; *(porf_tb8*)(MEM + vs + tj_slott(k)) = (porf_tb8)2; return v; }
static inline u32 tj_setref(u32 o, u32 k, u32 r, u8 t) { const u32 vs = tj_vals(o); TJ_KMARK(o, vs, k, t); TJ_ONOTE(o, k, r, t); *(f64*)(MEM + vs + tj_slotv(k)) = (f64)r; *(porf_tb8*)(MEM + vs + tj_slott(k)) = (porf_tb8)t; porf_gc_barrier_impl(o, 7); return r; }
static inline u32 tj_setnref(u32 o, u32 k, u32 r) { if (r > 1u) return tj_setref(o, k, r, 7); const u32 vs = tj_vals(o); TJ_KMARK(o, vs, k, 7); *(f64*)(MEM + vs + tj_slotv(k)) = 0.0; *(porf_tb8*)(MEM + vs + tj_slott(k)) = (porf_tb8)(r ? 0 : 7); return r; }
static inline u32 tj_alen(u32 a) { return (u32)*(i32*)(MEM + a); }
// TJ_LENCAP: length never past capacity (porffor keeping that), so one bound
#ifdef TJ_LENCAP
#define TJ_INB(a, i) ((i) < tj_alen(a))
#else
#define TJ_INB(a, i) ((i) < tj_alen(a) && (i) < (u32)*(i32*)(MEM + (a) + 8))
#endif
// a read checks the capacity alone: porffor keeps every slot from the length to the capacity a hole (truncation
// clears, growth zeroes), and a hole fails the read's decode as reading past the length would
static inline jsbits tj_ebits(u32 a, u32 i) {
#ifndef TJ_NOBOUNDS
  if (!TJ_LIKELY(i < (u32)*(i32*)(MEM + a + 8))) tj_fail(1);
#endif
  return *(jsbits*)(MEM + tj_ent(a) + 8ull * i);
}
// element access a capacity fact already covers (the generator checked the group's largest index, and a capacity only grows)
static inline jsbits tj_ebits_n(u32 a, u32 i) { return *(jsbits*)(MEM + tj_ent(a) + 8ull * i); }
// every index below b is below the capacity (a NaN bound runs no iterations)
// macros, so a failure names the line that asked
// short of capacity (a length set past it, porffor's holes beyond): grown as porffor's own store would, holes filled
__attribute__((noinline, cold)) static void tj_growcap(u32 a, f64 need, int line) {
  if (!(need >= 0.0 && need <= 16777216.0)) tj_fail_at(7, line);
  porf_arr_grow(a, (i32)ceil(need));
}
static inline void tj_needcf_at(u32 a, f64 b, int line) { if (!TJ_LIKELY(!(b > (f64)(u32)*(i32*)(MEM + a + 8)))) tj_growcap(a, b, line); }
#define tj_needcf(a, b) tj_needcf_at(a, b, __LINE__)
static inline void tj_needc_at(u32 a, u32 k, int line) { if (!TJ_LIKELY(k < (u32)*(i32*)(MEM + a + 8))) tj_growcap(a, (f64)k + 1.0, line); }
#define tj_needc(a, k) tj_needc_at(a, k, __LINE__)
static inline void tj_needl(u32 a, u32 k) { if (!TJ_LIKELY(TJ_INB(a, k))) tj_fail(8); }
#ifdef PORF_HOLE_NAN
// a NaN made canonical (a negative quiet one would read as boxed), in FP registers: the store stays a double's
static inline jsbits tj_jsnum(f64 v) { return porf_f64_to_bits(v == v ? v : __builtin_nan("")); }
#else
static inline jsbits tj_jsnum(f64 v) { jsbits b = porf_f64_to_bits(v); b = (b & JV_PATTERN) == JV_PATTERN ? 0x7FF8000000000000ull : b; return b == 0 ? TJ_ZERO : b; }
#endif
// within the length (a call-free run checked it)
static inline f64 tj_setenum_n(u32 a, u32 i, f64 v) { *(jsbits*)(MEM + tj_ent(a) + 8ull * i) = tj_jsnum(v); return v; }
// within the capacity: past the length it extends the length, as porffor's store does (the slots between stay holes)
static inline f64 tj_setenum_c(u32 a, u32 i, f64 v) { *(jsbits*)(MEM + tj_ent(a) + 8ull * i) = tj_jsnum(v); if (i >= tj_alen(a)) { if (i > tj_alen(a)) *(u32*)(MEM + a + 12) &= ~1u; *(i32*)(MEM + a) = (i32)i + 1; } return v; }
// numbers only (porffor's header flag): every entry below the length a number, so a read there is plain bits or the boxed
// zero. Not set yet: one scan sets it (any store of something else clears it again)
#define TJ_NUMF(a) (*(u32*)(MEM + (a) + 12) & 1u)
// pure to the compiler: its one write is the flag, which only this check reads, so values held across it stay held
#ifdef TJ_PROMO_COUNT
static u64 tj_promo_n, tj_promo_scanned;
static void tj_promo_report(void) { fprintf(stderr, "promotions %llu, entries scanned %llu\n", (unsigned long long)tj_promo_n, (unsigned long long)tj_promo_scanned); }
#endif
__attribute__((noinline, pure)) static int tj_promote(u32 a) {
#ifdef TJ_PROMO_COUNT
  static u64 n, scanned; static int reg; if (!reg) { reg = 1; atexit(tj_promo_report); } tj_promo_n = ++n; tj_promo_scanned = scanned += tj_alen(a);
#endif
  const u32 len = tj_alen(a);
  if (len > (u32)*(i32*)(MEM + a + 8)) return 0;
  const jsbits *e = (const jsbits*)(MEM + tj_ent(a));
  for (u32 i = 0; i < len; i++) if (!(TJ_ISNUM(e[i]) || e[i] == TJ_ZERO)) return 0;
  *(u32*)(MEM + a + 12) |= 1u;
  return 1;
}
static inline void tj_neednum(u32 a, u32 k) {
  if (!TJ_LIKELY(TJ_NUMF(a) && k < tj_alen(a)) && !(tj_promote(a) && k < tj_alen(a))) tj_fail(10);
}
#ifdef TJ_NONAN
// numbers-only arrays hold no real NaN: the one NaN there is the boxed zero, so the load goes straight to an FP register
static inline f64 tj_enum_nn(u32 a, u32 i) { const f64 d = *(f64*)(MEM + tj_ent(a) + 8ull * i); return d == d ? d : 0.0; }
#else
static inline f64 tj_enum_nn(u32 a, u32 i) { TJ_ENUM_TICK(); const jsbits b = tj_ebits_n(a, i); return porf_bits_to_f64(b == TJ_ZERO ? 0 : b); }
#endif
// a number element: plain bits, or the boxed zero
#if defined(TJ_PROVED) || defined(TJ_PROVED_E)
static inline f64 tj_enum(u32 a, u32 i) { TJ_ENUM_TICK(); jsbits b = tj_ebits(a, i); return b == TJ_ZERO ? 0.0 : porf_bits_to_f64(b); }
static inline f64 tj_enum_n(u32 a, u32 i) { TJ_ENUM_TICK(); jsbits b = tj_ebits_n(a, i); return b == TJ_ZERO ? 0.0 : porf_bits_to_f64(b); }
#else
static inline f64 tj_enum(u32 a, u32 i) { TJ_ENUM_TICK(); jsbits b = tj_ebits(a, i); if (!TJ_LIKELY(TJ_ISNUM(b))) { if (b == TJ_ZERO) return 0.0; tj_fail(2); } return porf_bits_to_f64(b); }
static inline f64 tj_enum_n(u32 a, u32 i) { TJ_ENUM_TICK(); jsbits b = tj_ebits_n(a, i); if (!TJ_LIKELY(TJ_ISNUM(b))) { if (b == TJ_ZERO) return 0.0; tj_fail(2); } return porf_bits_to_f64(b); }
#endif
static inline u32 tj_eref(u32 a, u32 i) { jsbits b = tj_ebits(a, i); if (!TJ_CKE((b & JV_PATTERN) == JV_PATTERN && (((b >> 43) & 0xFF) == 7 || ((b >> 43) & 0xFF) == 72))) tj_fail(3); return (u32)b; }
static inline u32 tj_eref_n(u32 a, u32 i) { jsbits b = tj_ebits_n(a, i); if (!TJ_CKE((b & JV_PATTERN) == JV_PATTERN && (((b >> 43) & 0xFF) == 7 || ((b >> 43) & 0xFF) == 72))) tj_fail(3); return (u32)b; }
static inline f64 tj_setenum(u32 a, u32 i, f64 v) {
  // past the end: porffor's store grows it as JavaScript does
  if (!TJ_LIKELY(i < tj_alen(a) && i < (u32)*(i32*)(MEM + a + 8))) { porf_arr_set(a, i, porf_box_num(v)); return v; }
  const jsbits b = tj_jsnum(v);
  *(jsbits*)(MEM + tj_ent(a) + 8ull * i) = b;
  return v;
}
// a constant index: never past the end in training's vectors; growing there is not handled (no call, so no reloads)
#define tj_setenumk(a, i, v) tj_setenumk_(a, i, v, __LINE__)
static inline f64 tj_setenumk_(u32 a, u32 i, f64 v, int line) {
#ifndef TJ_NOBOUNDS
  if (!TJ_LIKELY(TJ_INB(a, i))) tj_fail_at(4, line);
#endif
  const jsbits b = tj_jsnum(v);
  *(jsbits*)(MEM + tj_ent(a) + 8ull * i) = b;
  return v;
}
static inline u32 tj_setereff(u32 a, u32 i, u32 r, u8 t) {
  if (TJ_LIKELY(i < tj_alen(a) && i < (u32)*(i32*)(MEM + a + 8))) porf_arr_set_in(a, i, porf_box((f64)r, t)); else porf_arr_set(a, i, porf_box((f64)r, t));
  return r;
}
static inline f64 tj_push(u32 a, jsval v) { const u32 n = tj_alen(a); porf_arr_set(a, n, v); return (f64)(n + 1u); }
PORF_CC jsval p_builtins___Array_prototype_pop(jsval);
static inline jsval tj_pop(u32 a) { return p_builtins___Array_prototype_pop(porf_box((f64)a, 72)); }
// a slot as porffor's value (a function, for a method call)
static inline jsval tj_fjsv(u32 o, u32 k) { const u32 vs = tj_vals(o); return porf_box(*(f64*)(MEM + vs + tj_slotv(k)), *(u8*)(MEM + vs + tj_slott(k))); }
// references by the kind expected: an object (7) or an array (72), nothing else
static inline u32 tj_frefo(u32 o, u32 k) { if (!TJ_CKFO(TJ_FTYPE(o, k, 7))) tj_fail(15); const u64 b = tj_fbits(o, k); if (!TJ_CKFO(b != 0u)) tj_fail(16); return tj_dref(b); }
static inline u32 tj_frefa(u32 o, u32 k) { if (!TJ_CKF(TJ_FTYPE(o, k, 72))) tj_fail(17); return tj_dref(tj_fbits(o, k)); }
static inline u32 tj_erefo(u32 a, u32 i) { jsbits b = tj_ebits(a, i); if (!TJ_CKE((b & JV_PATTERN) == JV_PATTERN && ((b >> 43) & 0xFF) == 7 && (u32)b != 0u)) tj_fail(18); return (u32)b; }
static inline u32 tj_erefo_n(u32 a, u32 i) { jsbits b = tj_ebits_n(a, i); if (!TJ_CKE((b & JV_PATTERN) == JV_PATTERN && ((b >> 43) & 0xFF) == 7 && (u32)b != 0u)) tj_fail(18); return (u32)b; }
static inline u32 tj_erefa(u32 a, u32 i) { jsbits b = tj_ebits(a, i); if (!TJ_CKE((b & JV_PATTERN) == JV_PATTERN && ((b >> 43) & 0xFF) == 72)) tj_fail(19); return (u32)b; }
static inline u32 tj_erefa_n(u32 a, u32 i) { jsbits b = tj_ebits_n(a, i); if (!TJ_CKE((b & JV_PATTERN) == JV_PATTERN && ((b >> 43) & 0xFF) == 72)) tj_fail(19); return (u32)b; }
// a shape whose first n keys are these, each a plain writable data property (porffor's shape table)
extern i32 shapeTable;
static int tj_key_is(u32 key, u8 kt, const char *name) {
  const u32 n = (u32)strlen(name), len = *(u32*)(MEM + key);
  if (len != n) return 0;
  if (kt == 0xC3) return memcmp(MEM + key + 4, name, n) == 0;
  if (kt == 0x43) { for (u32 i = 0; i < n; i++) if (*(u16*)(MEM + key + 4 + 2 * i) != (u8)name[i]) return 0; return 1; }
  return 0;
}
static int tj_shape_has(u16 sh, const char *const *keys, u32 n) {
  if (sh < 4u || !shapeTable) return 0;
  const u32 node = (u32)shapeTable + 24u * sh;
  if (*(u16*)(MEM + node + 6) < n) return 0;
  const u32 desc = *(u32*)(MEM + node + 8);
  for (u32 i = 0; i < n; i++) {
    const u32 e = desc + 8u + 12u * i;
    const u8 fl = *(u8*)(MEM + e + 8);
    if ((fl & 1) || !(fl & 8)) return 0;
    if (!tj_key_is(*(u32*)(MEM + e + 4), *(u8*)(MEM + e + 9), keys[i])) return 0;
  }
  return 1;
}
// the slot of a key in a shape, a plain writable data property below 256 (else not what the read was typed for)
// field kinds (porffor's PORF_KINDS): the slots of shape sh holding names must never have held a non-number, and the
// ones relied on are kept, so a later mark on them (which porffor would make) shows at exit
extern i32 shapeKinds, shapeKindsCap;
static u64 *tj_relied; // [shape * 2 + class]: numbers, arrays
static void tj_kinds_report(void) {
  u64 n = 0;
  for (u32 x = 0; x < 2u * 65536u; x++) if (tj_relied[x] && shapeKinds && x / 2u < (u32)shapeKindsCap && (*(u64*)(MEM + (u32)shapeKinds + 8u * x) & tj_relied[x])) n++;
  u64 relied = 0; for (u32 x = 0; x < 2u * 65536u; x++) relied += tj_relied[x] != 0;
  if (n) fprintf(stderr, "tj: field kinds broken on %llu shapes after typed code relied on them\n", (unsigned long long)n);
  else if (getenv("TJ_KINDS_REPORT")) fprintf(stderr, "tj: field kinds held (%llu shape kinds relied on)\n", (unsigned long long)relied);
}
static u32 tj_shape_find_opt(u16 sh, const char *name);
__attribute__((noinline, cold)) static void tj_kinds_need(u16 sh, const char *const *keys, int n, int cls) {
  if (!tj_relied) { tj_relied = calloc(2 * 65536, sizeof(u64)); atexit(tj_kinds_report); }
  u64 m = 0;
  for (int i = 0; i < n; i++) { const u32 k = tj_shape_find_opt(sh, keys[i]); if (k < 63u) m |= 1ull << k; else if (k != 0xFFFFFFFFu) tj_fail(44); }
  const u64 have = shapeKinds && sh < (u32)shapeKindsCap ? *(u64*)(MEM + (u32)shapeKinds + 16u * sh + 8u * cls) : 0;
  if (have & m) {
    // TJ_KINDS_SOFT (diagnosis only, unsound): name the slots and go on
    if (!getenv("TJ_KINDS_SOFT")) tj_fail(45 + cls);
    for (int i = 0; i < n; i++) { const u32 k = tj_shape_find_opt(sh, keys[i]); if (k < 63u && (have >> k & 1)) fprintf(stderr, "tj kinds %d: shape %u key %s\n", cls, sh, keys[i]); }
    m &= ~have;
  }
  tj_relied[2u * sh + cls] |= m;
}
__attribute__((noinline, cold)) static u32 tj_shape_find(u16 sh, const char *name) {
  if (sh >= 4u && shapeTable) {
    const u32 node = (u32)shapeTable + 24u * sh, n = *(u16*)(MEM + node + 6), desc = *(u32*)(MEM + node + 8);
    for (u32 i = 0; i < n && i < 256u; i++) {
      const u32 e = desc + 8u + 12u * i;
      if (!tj_key_is(*(u32*)(MEM + e + 4), *(u8*)(MEM + e + 9), name)) continue;
      const u8 fl = *(u8*)(MEM + e + 8);
      if ((fl & 1) || !(fl & 8)) break;
      return i;
    }
  }
  tj_fail(42);
}
static u32 tj_shape_find_opt(u16 sh, const char *name) {
  if (sh >= 4u && shapeTable) {
    const u32 node = (u32)shapeTable + 24u * sh, n = *(u16*)(MEM + node + 6), desc = *(u32*)(MEM + node + 8);
    for (u32 i = 0; i < n && i < 256u; i++) {
      const u32 e = desc + 8u + 12u * i;
      if (!tj_key_is(*(u32*)(MEM + e + 4), *(u8*)(MEM + e + 9), name)) continue;
      const u8 fl = *(u8*)(MEM + e + 8);
      if ((fl & 1) || !(fl & 8)) break;
      return i;
    }
  }
  return 0xFFFFFFFFu;
}
#ifdef TJ_OBJS
// field shapes (porffor's PORF_OBJS): per shape and slot the shape of the objects stored there, 0 none, 0xffff more
// than one; at slot 63 whether an object ever left the shape. What typed code relied on is checked again at exit
extern i32 shapeObjs, shapeObjsCap;
typedef int (*tj_accf)(u16);
static struct { u16 sh, k, rec; } *tj_orel; static u32 tj_oreln, tj_orelc;
static u16 tj_orec(u32 sh, u32 k) { return shapeObjs && sh < (u32)shapeObjsCap ? *(u16*)(MEM + (u32)shapeObjs + 128u * sh + 2u * k) : 0; }
static void tj_objs_report(void) {
  u32 bad = 0;
  for (u32 i = 0; i < tj_oreln; i++) if (tj_orec(tj_orel[i].sh, tj_orel[i].k) != tj_orel[i].rec || tj_orec(tj_orel[i].rec, 63)) bad++;
  if (bad) fprintf(stderr, "tj: field shapes broken in %u of %u slots after typed code relied on them\n", bad, tj_oreln);
  else if (getenv("TJ_KINDS_REPORT")) fprintf(stderr, "tj: field shapes held (%u slots relied on)\n", tj_oreln);
}
__attribute__((noinline, cold)) static void tj_objs_need(u16 sh, const char *key, tj_accf acc) {
  if (!tj_orel) { tj_orelc = 256; tj_orel = malloc(tj_orelc * sizeof *tj_orel); atexit(tj_objs_report); }
  const u32 k = tj_shape_find_opt(sh, key);
  if (k == 0xFFFFFFFFu) return;
  if (k >= 63u) tj_fail(48);
  const u16 rec = tj_orec(sh, k);
  // TJ_OBJS_SOFT (diagnosis only, unsound): say why and go on
  const int why = rec == 0 ? 51 : rec == 0xFFFFu ? 52 : tj_orec(rec, 63) ? 50 : !acc(rec) ? 49 : 0;
  if (why) { static int soft = -1; if (soft < 0) soft = getenv("TJ_OBJS_SOFT") != NULL; if (!soft) tj_fail(why); fprintf(stderr, "tj objs %d: shape %u key %s rec %u\n", why, sh, key, rec); return; }
  if (tj_oreln == tj_orelc) { tj_orelc *= 2; tj_orel = realloc(tj_orel, tj_orelc * sizeof *tj_orel); }
  tj_orel[tj_oreln].sh = sh; tj_orel[tj_oreln].k = (u16)k; tj_orel[tj_oreln].rec = rec; tj_oreln++;
}
// a typed store of an object into a field: recorded as porffor's stores are
__attribute__((noinline, cold)) static void tj_onote_slow(u32 sh, u32 k, u16 vs) {
  if (!shapeObjs || sh >= (u32)shapeObjsCap) tj_fail(47);
  u16 *p = (u16*)(MEM + (u32)shapeObjs + 128u * sh + 2u * k);
  *p = *p == 0 ? vs : 0xFFFFu;
}
static inline void tj_onote(u32 o, u32 k, u32 r) {
  const u32 sh = *(u16*)(MEM + o + 6);
  if (sh < 4u || k >= 63u || r == 0u) return;
  u16 vs = *(u16*)(MEM + r + 6); if (!vs) vs = 0xFFFFu;
  if (!(shapeObjs && sh < (u32)shapeObjsCap && *(u16*)(MEM + (u32)shapeObjs + 128u * sh + 2u * k) == vs)) tj_onote_slow(sh, k, vs);
}
#endif
static inline u32 tj_idxi(i64 k) { if (!TJ_LIKELY((u64)k < 4294967296ull)) tj_fail(6); return (u32)k; }
#if defined(TJ_NOBOUNDS) || defined(TJ_NOIDX)
static inline u32 tj_idx(f64 d) { return (u32)d; }
#else
static inline u32 tj_idx(f64 d) { u32 k = (u32)d; if (!TJ_LIKELY((f64)k == d)) tj_fail(5); return k; }
#endif
// a number field used as an index, decoded from its bits: an exact integer below 2^32 (else the double's own path)
__attribute__((noinline, cold, pure)) static u32 tj_fidx_slow(u64 b) { f64 d; __builtin_memcpy(&d, &b, 8); return tj_idx(d); }
static inline u32 tj_bidx(u64 b) {
  const u32 er = (u32)(b >> 52);
  if (TJ_LIKELY(er - 1023u <= 31u && (b << ((er - 1011u) & 63)) == 0)) return (u32)(((b & 0xFFFFFFFFFFFFFull) | (1ull << 52)) >> ((1075u - er) & 63));
  return b == 0 ? 0u : tj_fidx_slow(b);
}
static inline u32 tj_fidx_n(u32 o, u32 k) { return tj_bidx(tj_fbits(o, k)); }
static inline u32 tj_fidx(u32 o, u32 k) { if (!TJ_LIKELY(TJ_FTYPE(o, k, 1))) tj_fail(11); return tj_bidx(tj_fbits(o, k)); }
// an index copy of a number variable, decoded once from its bits: ~0 when not an exact index, so a use falls back
static inline u32 tj_bidx_q(u64 b) { const u32 er = (u32)(b >> 52); if (TJ_LIKELY(er - 1023u <= 31u && (b << ((er - 1011u) & 63)) == 0)) return (u32)(((b & 0xFFFFFFFFFFFFFull) | (1ull << 52)) >> ((1075u - er) & 63)); return b == 0 ? 0u : ~0u; }
static inline u32 tj_fidxq(u32 o, u32 k) { return tj_bidx_q(tj_fbits(o, k)); }
static inline u32 tj_eidxq(u32 a, u32 i) { const jsbits b = tj_ebits_n(a, i); return b == TJ_ZERO ? 0u : tj_bidx_q(b); }
static inline u32 tj_ix(u32 ix, f64 v) { return TJ_LIKELY(ix != ~0u) ? ix : tj_idx(v); }
// a number element used as an index, from its bits (the boxed +0 is 0)
static inline u32 tj_eidx(u32 a, u32 i) { const jsbits b = tj_ebits(a, i); return b == TJ_ZERO ? 0u : tj_bidx(b); }
static inline u32 tj_eidx_n(u32 a, u32 i) { const jsbits b = tj_ebits_n(a, i); return b == TJ_ZERO ? 0u : tj_bidx(b); }
static inline int tj_truthy(f64 d) { return d != 0.0 && d == d; }
// Math.max and min: NaN if either is, +0 over -0
static inline f64 tj_max(f64 a, f64 b) { if (a != a || b != b) return porf_bits_to_f64(0x7FF8000000000000ull); if (a == b) return a == 0.0 ? (signbit(a) ? b : a) : a; return a > b ? a : b; }
static inline f64 tj_min(f64 a, f64 b) { if (a != a || b != b) return porf_bits_to_f64(0x7FF8000000000000ull); if (a == b) return a == 0.0 ? (signbit(a) ? a : b) : a; return a < b ? a : b; }
// the same reads given an object's values block (a values base the generator holds)
#ifdef TJ_TRUST
#define TJ_FTYPEV(vs, k, t) 1
#else
#define TJ_FTYPEV(vs, k, t) (*(u8*)(MEM + (vs) + tj_slott(k)) == (t))
#endif
static inline u64 tj_fbitsv(u32 vs, u32 k) { return *(u64*)(MEM + vs + tj_slotv(k)); }
// an object's values block: o + 16 unless it grew (the moved path opaque, so reads keep o + 16 rather than the load)
__attribute__((noinline, cold, pure)) static u32 tj_vb_moved(u32 o) { return *(u32*)(MEM + o + 12); }
static inline u32 tj_vb(u32 o) { const u32 e = o + 16u; if (TJ_LIKELY(*(u32*)(MEM + o + 12) == e)) return e; return tj_vb_moved(o); }
static inline f64 tj_fnum_v(u32 vs, u32 k) { if (!TJ_LIKELY(TJ_FTYPEV(vs, k, 1))) tj_fail(11); return *(f64*)(MEM + vs + tj_slotv(k)); }
static inline u32 tj_fnref_v(u32 vs, u32 k) { const u8 t = *(u8*)(MEM + vs + tj_slott(k)); if (t == 7) { const u64 b = tj_fbitsv(vs, k); return b ? tj_dref(b) : 0u; } if (!TJ_LIKELY(t == 0)) tj_fail(13); return 1u; }
static inline int tj_fbool_v(u32 vs, u32 k) { if (!TJ_LIKELY(TJ_FTYPEV(vs, k, 2))) tj_fail(14); return *(f64*)(MEM + vs + tj_slotv(k)) != 0.0; }
static inline f64 tj_fnum_n_v(u32 vs, u32 k) { return *(f64*)(MEM + vs + tj_slotv(k)); }
static inline int tj_fbool_n_v(u32 vs, u32 k) { return *(f64*)(MEM + vs + tj_slotv(k)) != 0.0; }
static inline u32 tj_frefa_n_v(u32 vs, u32 k) { return tj_dref(tj_fbitsv(vs, k)); }
static inline u32 tj_frefo_n_v(u32 vs, u32 k) { const u64 b = tj_fbitsv(vs, k); if (!TJ_CKFO(b != 0u)) tj_fail(16); return tj_dref(b); }
static inline f64 tj_setnum_v(u32 o, u32 vs, u32 k, f64 v) { TJ_KMARK(o, vs, k, 1); *(f64*)(MEM + vs + tj_slotv(k)) = v; *(porf_tb8*)(MEM + vs + tj_slott(k)) = (porf_tb8)1; return v; }
static inline int tj_setbool_v(u32 o, u32 vs, u32 k, int v) { TJ_KMARK(o, vs, k, 2); *(f64*)(MEM + vs + tj_slotv(k)) = v ? 1.0 : 0.0; *(porf_tb8*)(MEM + vs + tj_slott(k)) = (porf_tb8)2; return v; }
static inline u32 tj_frefo_v(u32 vs, u32 k) { if (!TJ_CKFO(TJ_FTYPEV(vs, k, 7))) tj_fail(15); const u64 b = tj_fbitsv(vs, k); if (!TJ_CKFO(b != 0u)) tj_fail(16); return tj_dref(b); }
static inline u32 tj_frefa_v(u32 vs, u32 k) { if (!TJ_CKF(TJ_FTYPEV(vs, k, 72))) tj_fail(17); return tj_dref(tj_fbitsv(vs, k)); }
static inline u32 tj_fidx_n_v(u32 vs, u32 k) { return tj_bidx(tj_fbitsv(vs, k)); }
static inline u32 tj_fidx_v(u32 vs, u32 k) { if (!TJ_LIKELY(TJ_FTYPEV(vs, k, 1))) tj_fail(11); return tj_bidx(tj_fbitsv(vs, k)); }
static inline u32 tj_fidxq_v(u32 vs, u32 k) { return tj_bidx_q(tj_fbitsv(vs, k)); }
static inline void tj_ftk_v(u32 vs, u32 g, u64 mask, u64 want) { if (!TJ_CKFK((*(u64*)(MEM + vs + 72u * g) & mask) == want)) tj_fail(9); }
static inline void tj_ftk4_v(u32 vs, u32 off, u32 mask, u32 want) { if (!TJ_CKFK((*(u32*)(MEM + vs + off) & mask) == want)) tj_fail(9); }
