// sl.js's solve, typed by hand over porffor's own objects (a typed tier's output, written before its emitter)
#ifndef TJ_SL_C
#define TJ_SL_C
#define TJ_LIKELY(x) __builtin_expect(!!(x), 1)
__attribute__((noinline, noreturn, cold)) static void tj_fail(int why) { fprintf(stderr, "tj: assumption failed (%d)\n", why); abort(); }
static inline u32 tj_slotv(u32 k) { return 8 + 8 * k + ((k >> 3) << 3); }
static inline u32 tj_vals(u32 o) { return *(u32*)(MEM + o + 12); }
static inline f64 tj_fnum(u32 o, u32 k) { return *(f64*)(MEM + tj_vals(o) + tj_slotv(k)); }
static inline u32 tj_fref(u32 o, u32 k) { return (u32)*(f64*)(MEM + tj_vals(o) + tj_slotv(k)); }
static inline void tj_setnum(u32 o, u32 k, f64 v) { *(f64*)(MEM + tj_vals(o) + tj_slotv(k)) = v; }
static inline u32 tj_alen(u32 a) { return (u32)*(i32*)(MEM + a); }
static inline jsbits tj_ebits(u32 a, u32 i) {
  if (!TJ_LIKELY(i < tj_alen(a) && i < (u32)*(i32*)(MEM + a + 8))) tj_fail(1);
  return *(jsbits*)(MEM + *(u32*)(MEM + a + 4) + 8ull * i);
}
static inline f64 tj_enum(u32 a, u32 i) { jsbits b = tj_ebits(a, i); if (!TJ_LIKELY(b - 1u < JV_PATTERN - 1u)) { if (b == JV_ZERO_BITS) return 0.0; tj_fail(2); } return porf_bits_to_f64(b); }
static inline u32 tj_eref(u32 a, u32 i) { jsbits b = tj_ebits(a, i); if (!TJ_LIKELY((b & (JV_PATTERN | (0xFFull << 43))) == (JV_PATTERN | (7ull << 43)))) tj_fail(3); return (u32)b; }
static inline void tj_setenum(u32 a, u32 i, f64 v) {
  if (!TJ_LIKELY(i < tj_alen(a) && i < (u32)*(i32*)(MEM + a + 8))) tj_fail(4);
  jsbits b = porf_f64_to_bits(v); b = (b & JV_PATTERN) == JV_PATTERN ? 0x7FF8000000000000ull : b; b = b == 0 ? JV_ZERO_BITS : b;
  *(jsbits*)(MEM + *(u32*)(MEM + a + 4) + 8ull * i) = b;
}
static inline u32 tj_idx(f64 d) { u32 k = (u32)d; if (!TJ_LIKELY((f64)k == d)) tj_fail(5); return k; }
enum { MP_lv, MP_av, MP_invMass };
enum { B_id, B_motionType, B_mp };
enum { P_r1, P_r2, P_i1, P_i2, P_em, P_tl };
enum { CP_nc, CP_dist };
enum { C_bA, C_bB, C_normal, C_tangent1, C_friction, C_imA, C_imB, C_fr, C_ncp, C_cps };

static int tj_solve(jsval contactConstraints, jsval bodies_, jsval constraintIndices, jsval *ret) {
  if (contactConstraints.type != 7 || bodies_.type != 7 || constraintIndices.type != 72) return 0;
  const u32 cons = tj_fref((u32)contactConstraints.val, 0), bods = tj_fref((u32)bodies_.val, 0), order = (u32)constraintIndices.val;
  f64 applied = 0;
  f64 lvA0 = 0, lvA1 = 0, lvA2 = 0, avA0 = 0, avA1 = 0, avA2 = 0, lvB0 = 0, lvB1 = 0, lvB2 = 0, avB0 = 0, avB1 = 0, avB2 = 0;
  for (u32 oi = 0; oi < tj_alen(order); oi++) {
    u32 c = tj_eref(cons, tj_idx(tj_enum(order, oi)));
    u32 bA = tj_eref(bods, tj_idx(tj_fnum(c, C_bA))), bB = tj_eref(bods, tj_idx(tj_fnum(c, C_bB)));
    const int movingA = tj_fnum(bA, B_motionType) != 0, movingB = tj_fnum(bB, B_motionType) != 0;
    if (!movingA && !movingB) continue;
    u32 normal = tj_fref(c, C_normal), tangent1 = tj_fref(c, C_tangent1); f64 friction = tj_fnum(c, C_friction);
    if (movingA) { u32 mp = tj_fref(bA, B_mp), lv = tj_fref(mp, MP_lv), av = tj_fref(mp, MP_av);
      lvA0 = tj_enum(lv, 0); lvA1 = tj_enum(lv, 1); lvA2 = tj_enum(lv, 2); avA0 = tj_enum(av, 0); avA1 = tj_enum(av, 1); avA2 = tj_enum(av, 2);
    } else lvA0 = lvA1 = lvA2 = avA0 = avA1 = avA2 = 0;
    if (movingB) { u32 mp = tj_fref(bB, B_mp), lv = tj_fref(mp, MP_lv), av = tj_fref(mp, MP_av);
      lvB0 = tj_enum(lv, 0); lvB1 = tj_enum(lv, 1); lvB2 = tj_enum(lv, 2); avB0 = tj_enum(av, 0); avB1 = tj_enum(av, 1); avB2 = tj_enum(av, 2);
    } else lvB0 = lvB1 = lvB2 = avB0 = avB1 = avB2 = 0;
    u32 cps = tj_fref(c, C_cps);
    f64 sum = 0;
    for (f64 i = 0; i < tj_fnum(c, C_ncp); i++) sum += tj_fnum(tj_fref(tj_eref(cps, tj_idx(i)), CP_nc), P_tl);
    u32 fr = tj_fref(c, C_fr), r1 = tj_fref(fr, P_r1), r2 = tj_fref(fr, P_r2);
    f64 jv = tj_enum(tangent1, 0) * (lvA0 - lvB0) + tj_enum(tangent1, 1) * (lvA1 - lvB1) + tj_enum(tangent1, 2) * (lvA2 - lvB2);
    jv += tj_enum(r1, 0) * avA0 + tj_enum(r1, 1) * avA1 + tj_enum(r1, 2) * avA2;
    jv -= tj_enum(r2, 0) * avB0 + tj_enum(r2, 1) * avB1 + tj_enum(r2, 2) * avB2;
    f64 lambda = tj_fnum(fr, P_tl) + tj_fnum(fr, P_em) * jv;
    const f64 maxF = friction * sum;
    if (lambda > maxF) lambda = maxF; else if (lambda < -maxF) lambda = -maxF;
    f64 delta = lambda - tj_fnum(fr, P_tl);
    tj_setnum(fr, P_tl, lambda);
    if (delta != 0) {
      applied++;
      if (movingA) { u32 i1 = tj_fref(fr, P_i1); f64 s = delta * tj_fnum(c, C_imA);
        lvA0 -= tj_enum(tangent1, 0) * s; lvA1 -= tj_enum(tangent1, 1) * s; lvA2 -= tj_enum(tangent1, 2) * s;
        avA0 -= tj_enum(i1, 0) * delta; avA1 -= tj_enum(i1, 1) * delta; avA2 -= tj_enum(i1, 2) * delta; }
      if (movingB) { u32 i2 = tj_fref(fr, P_i2); f64 s = delta * tj_fnum(c, C_imB);
        lvB0 += tj_enum(tangent1, 0) * s; lvB1 += tj_enum(tangent1, 1) * s; lvB2 += tj_enum(tangent1, 2) * s;
        avB0 += tj_enum(i2, 0) * delta; avB1 += tj_enum(i2, 1) * delta; avB2 += tj_enum(i2, 2) * delta; }
    }
    for (f64 i = 0; i < tj_fnum(c, C_ncp); i++) {
      u32 row = tj_fref(tj_eref(cps, tj_idx(i)), CP_nc), q1 = tj_fref(row, P_r1), q2 = tj_fref(row, P_r2);
      f64 jn = tj_enum(normal, 0) * (lvA0 - lvB0) + tj_enum(normal, 1) * (lvA1 - lvB1) + tj_enum(normal, 2) * (lvA2 - lvB2);
      jn += tj_enum(q1, 0) * avA0 + tj_enum(q1, 1) * avA1 + tj_enum(q1, 2) * avA2;
      jn -= tj_enum(q2, 0) * avB0 + tj_enum(q2, 1) * avB1 + tj_enum(q2, 2) * avB2;
      const f64 x = tj_fnum(row, P_tl) + tj_fnum(row, P_em) * (jn + 0.01), total = x > 0 ? x : 0;
      delta = total - tj_fnum(row, P_tl);
      tj_setnum(row, P_tl, total);
      if (delta == 0) continue;
      applied++;
      if (movingA) { u32 i1 = tj_fref(row, P_i1); f64 s = delta * tj_fnum(c, C_imA);
        lvA0 -= tj_enum(normal, 0) * s; lvA1 -= tj_enum(normal, 1) * s; lvA2 -= tj_enum(normal, 2) * s;
        avA0 -= tj_enum(i1, 0) * delta; avA1 -= tj_enum(i1, 1) * delta; avA2 -= tj_enum(i1, 2) * delta; }
      if (movingB) { u32 i2 = tj_fref(row, P_i2); f64 s = delta * tj_fnum(c, C_imB);
        lvB0 += tj_enum(normal, 0) * s; lvB1 += tj_enum(normal, 1) * s; lvB2 += tj_enum(normal, 2) * s;
        avB0 += tj_enum(i2, 0) * delta; avB1 += tj_enum(i2, 1) * delta; avB2 += tj_enum(i2, 2) * delta; }
    }
    if (movingA) { u32 mp = tj_fref(bA, B_mp), lv = tj_fref(mp, MP_lv), av = tj_fref(mp, MP_av);
      tj_setenum(lv, 0, lvA0); tj_setenum(lv, 1, lvA1); tj_setenum(lv, 2, lvA2); tj_setenum(av, 0, avA0); tj_setenum(av, 1, avA1); tj_setenum(av, 2, avA2); }
    if (movingB) { u32 mp = tj_fref(bB, B_mp), lv = tj_fref(mp, MP_lv), av = tj_fref(mp, MP_av);
      tj_setenum(lv, 0, lvB0); tj_setenum(lv, 1, lvB1); tj_setenum(lv, 2, lvB2); tj_setenum(av, 0, avB0); tj_setenum(av, 1, avB1); tj_setenum(av, 2, avB2); }
  }
  *ret = porf_box_num(applied);
  return 1;
}
#endif
