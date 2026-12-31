/* CFD 풀이기의 핵심. 식과 근거는 components/vent/cfd.ts 머리말.
   칸 크기는 축마다 다를 수 있다(벽 쪽을 촘촘하게). 값은 칸 가운데, 면 속도 U,V,W 는 칸 사이.
   고치면: node scripts/build-wasm.mjs  (clang, wasm-ld 필요. 만든 components/vent/kernel.ts 를 함께 커밋) */
#define EXPORT(n) __attribute__((export_name(#n)))
typedef float f32;
#define R restrict
#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define MIN(a, b) ((a) < (b) ? (a) : (b))
#define ABS(a) __builtin_fabsf(a)
#define SQRT(a) __builtin_sqrtf(a)
enum { LAMINAR, ZERO, KE, RNG, SST, LES };
enum { NF = 8 }; /* u v w T X C k e(엡실론 또는 오메가) */

static int nx, ny, nz, nxy, n, cur, model, slipz, mask;
static f32 nu, prl, bg, tref;
static f32 *F[2][NF], *M[NF], *U, *V, *W, *nut, *K, *S2, *Gb, *lw, *drag, *heat, *wet, *gas, *ua, *tw, *rhs, *aux, *p, *tmp;
static f32 *dx, *dy, *dz, *hx, *hy, *hz, *Fy, *By, *Fz, *Bz; /* hx[i]: 칸 i-1 과 i 가운데 사이 거리 */
static f32 *shelf, *beta; static int shelves; /* 가로 판(층 바닥, 분뇨벨트): shelf[V 와 같은 자리] <0 막힘, >0 저항 /m (구멍 난 판), 0 없음. beta: 압력이 그 면을 미는 비율 */
static f32 *zz, *dd, *qq;
static double *ey, *ez, *line;
static unsigned char *at;

static f32 *take(int k) { f32 *r = (f32 *)at; at += ((unsigned)k * 4 + 15) & ~15u; return r; }

/* 배열 자리를 잡고 끝 주소를 돌려준다 */
EXPORT(setup)
unsigned setup(unsigned char *base, int a, int b, int c) {
  at = base; nx = a; ny = b; nz = c; nxy = nx * ny; n = nxy * nz; cur = 0;
  for (int t = 0; t < 2; t++) for (int q = 0; q < NF; q++) F[t][q] = take(n);
  for (int q = 0; q < NF; q++) M[q] = take(n);
  U = take((nx + 1) * ny * nz); V = take(nx * (ny + 1) * nz); W = take(nxy * (nz + 1));
  nut = take(n); K = take(n); S2 = take(n); Gb = take(n); lw = take(n); drag = take(n); heat = take(n); wet = take(n); gas = take(n); ua = take(n); tw = take(n);
  rhs = take(n); aux = take(n); p = take(n); tmp = take(8 * nx + 160);
  dx = take(nx); dy = take(ny); dz = take(nz); hx = take(nx + 1); hy = take(ny + 1); hz = take(nz + 1);
  Fy = take(ny * ny); By = take(ny * ny); Fz = take(nz * nz); Bz = take(nz * nz);
  shelf = take(nx * (ny + 1) * nz); beta = take(nx * (ny + 1) * nz); zz = take(n); dd = take(n); qq = take(n);
  ey = (double *)take(2 * ny); ez = (double *)take(2 * nz); line = (double *)take(8 * nx);
  return (unsigned)at;
}
EXPORT(ptr)
void *ptr(int id) {
  if (id < 8) return F[0][id];
  if (id < 16) return F[1][id - 8];
  if (id < 24) return M[id - 16];
  void *t[] = {U, V, W, nut, K, lw, drag, heat, wet, gas, ua, tw, rhs, dx, dy, dz, hx, hy, hz, Fy, By, Fz, Bz, ey, ez, S2, p, shelf};
  return t[id - 24];
}
EXPORT(option)
void option(int m, int slip, int fields, f32 v, f32 pr, f32 b, f32 t0) { model = m; slipz = slip; mask = fields; nu = v; prl = pr; bg = b; tref = t0; }
EXPORT(shelve)
void shelve(int on) { shelves = on; }
#define SHUT(i, j, k) (shelf[(i) + nx * ((j) + (ny + 1) * (k))] < 0)
EXPORT(which)
int which(void) { return cur; }

static inline f32 lnf(f32 x) {
  union { f32 f; int i; } a = {x};
  int e = (a.i >> 23) - 127;
  a.i = (a.i & 0x7fffff) | 0x3f800000;
  f32 m = a.f, s = (m - 1.f) / (m + 1.f), q = s * s;
  return 0.6931472f * e + 2.f * s * (1.f + q * (0.3333333f + q * (0.2f + q * 0.1428571f)));
}
static inline f32 th(f32 x) { x = MIN(x, 3.f); return x * (27.f + x * x) / (27.f + 9.f * x * x); }

#define CMU 0.09f
#define C14 0.5477226f  /* 0.09^0.25 */
#define C34 0.1643168f  /* 0.09^0.75 */
#define KAP 0.41f

/* 난류 점성과 변형률을 구하고, 안정한 걸음 크기를 돌려준다 */
EXPORT(prepare)
f32 prepare(f32 cap, f32 cfl, f32 floor) {
  const f32 *u = F[cur][0], *v = F[cur][1], *w = F[cur][2], *T = F[cur][3], *k = F[cur][6], *e = F[cur][7];
  f32 peak = floor;
  for (int c = 0, z = 0; z < nz; z++) for (int j = 0; j < ny; j++) {
    int s1 = j ? nx : 0, s2 = j < ny - 1 ? nx : 0, t1 = z ? nxy : 0, t2 = z < nz - 1 ? nxy : 0;
    f32 iy = 1.f / ((s1 ? hy[j] : 0) + (s2 ? hy[j + 1] : 0) + 1e-20f), iz = 1.f / ((t1 ? hz[z] : 0) + (t2 ? hz[z + 1] : 0) + 1e-20f), ry = 1.f / dy[j], rz = nz > 1 ? 1.f / dz[z] : 0;
    if (!s1 && !s2) iy = 0;
    if (!t1 && !t2) iz = 0;
    for (int i = 0; i < nx; i++, c++) {
      int a = i > 0, b = i < nx - 1;
      if (shelves) { s1 = j && !SHUT(i, j, z) ? nx : 0; s2 = j < ny - 1 && !SHUT(i, j + 1, z) ? nx : 0; iy = s1 || s2 ? 1.f / ((s1 ? hy[j] : 0) + (s2 ? hy[j + 1] : 0)) : 0; }
      f32 ix = 1.f / ((a ? hx[i] : 0) + (b ? hx[i + 1] : 0) + 1e-20f), rx = 1.f / dx[i];
      f32 sp = SQRT(u[c] * u[c] + v[c] * v[c] + w[c] * w[c]), m = 0;
      if (model > ZERO) {
        f32 g[9] = {(u[c + b] - u[c - a]) * ix, (u[c + s2] - u[c - s1]) * iy, (u[c + t2] - u[c - t1]) * iz, (v[c + b] - v[c - a]) * ix, (v[c + s2] - v[c - s1]) * iy, (v[c + t2] - v[c - t1]) * iz, (w[c + b] - w[c - a]) * ix, (w[c + s2] - w[c - s1]) * iy, (w[c + t2] - w[c - t1]) * iz};
        f32 d1 = g[1] + g[3], d2 = g[2] + g[6], d3 = g[5] + g[7], ss = 2.f * (g[0] * g[0] + g[4] * g[4] + g[8] * g[8]) + d1 * d1 + d2 * d2 + d3 * d3;
        S2[c] = ss;
        if (model == KE) m = CMU * k[c] * k[c] / e[c];
        else if (model == RNG) m = 0.0845f * k[c] * k[c] / e[c];
        else if (model == SST) { f32 y = lw[c], q = MAX(2.f * SQRT(k[c]) / (CMU * e[c] * y), 500.f * nu / (y * y * e[c])); m = 0.31f * k[c] / MAX(0.31f * e[c], SQRT(ss) * th(q * q)); }
        else { /* WALE (Nicoud & Ducros 1999) */
          f32 q[9], tr = 0, sd = 0;
          for (int r = 0; r < 3; r++) for (int o = 0; o < 3; o++) q[r * 3 + o] = g[r * 3] * g[o] + g[r * 3 + 1] * g[3 + o] + g[r * 3 + 2] * g[6 + o];
          tr = (q[0] + q[4] + q[8]) / 3.f;
          for (int r = 0; r < 3; r++) for (int o = 0; o < 3; o++) { f32 x = 0.5f * (q[r * 3 + o] + q[o * 3 + r]) - (r == o ? tr : 0); sd += x * x; }
          f32 h = ss * 0.5f, vol = dx[i] * dy[j] * dz[z], l = 1.f; /* 세제곱근: 뉴턴 */
          l = SQRT(SQRT(vol)); for (int r = 0; r < 4; r++) l = (2.f * l + vol / (l * l)) / 3.f;
          f32 qs = SQRT(SQRT(sd));
          m = 0.1056f * l * l * (sd * qs * qs) / (h * h * SQRT(h) + sd * qs + 1e-12f);
        }
        Gb[c] = bg * m / 0.9f * (T[c - s1] - T[c + s2]) * iy; /* 부력이 만드는 난류: 아래가 더우면 + */
        m = MIN(m, 1.f);
      } else if (model == ZERO) m = 0.03874f * sp * lw[c];
      nut[c] = m;
      f32 df = model == LAMINAR ? nu / MIN(1.f, prl) : nu / prl + m * 1.4f;
      f32 r = 1.25f * (ABS(u[c]) * rx + ABS(v[c]) * ry + ABS(w[c]) * rz) + 2.f * df * (rx * rx + ry * ry + rz * rz);
      peak = MAX(peak, r);
    }
  }
  f32 dt = cfl / MAX(peak, 1e-6f);
  return MIN(dt, cap);
}

/* 면 흐름: 제한자를 쓴 2차 풍상(van Leer; LES 는 중앙차분에 가까운 limitedLinear) - 확산. 칸 크기가 달라도 2차 */
#define BODY(EU, ED, FA, FB, IH) \
  for (int i = 0; i < m; i++) { \
    f32 q = vel[i], d = y[i] - x[i], e = q >= 0 ? (x[i] - xx[i]) * (EU) : (yy[i] - y[i]) * (ED), t = e * d; \
    f32 s; \
    if (les) { f32 ad = ABS(d) * 0.5f, ae = ABS(e), v = MIN(ad, ae); s = d > 0 ? 2.f * v : -2.f * v; } else { f32 z = e + d; s = 2.f * t / (z == 0 ? 1.f : z); } \
    s = t > 0 ? s : 0.f; \
    f32 up = x[i] + s * (FA), dn = y[i] - s * (FB); \
    o[i] = q * (q >= 0 ? up : dn) - 0.5f * (ka[i] + kb[i]) * d * (IH); \
  }
#define ARGS f32 *R o, const f32 *R vel, const f32 *R xx, const f32 *R x, const f32 *R y, const f32 *R yy, const f32 *R ka, const f32 *R kb
/* 한 줄이 같은 간격일 때 (높이·폭 방향) */
static void flux(ARGS, f32 eu, f32 ed, f32 fa, f32 fb, f32 ih, int m, int les) { if (les) { BODY(eu, ed, fa, fb, ih) } else { BODY(eu, ed, fa, fb, ih) } }
/* 칸마다 간격이 다를 때 (길이 방향) */
static void fluxv(ARGS, const f32 *R eu, const f32 *R ed, const f32 *R fa, const f32 *R fb, const f32 *R ih, int m, int les) { if (les) { BODY(eu[i], ed[i], fa[i], fb[i], ih[i]) } else { BODY(eu[i], ed[i], fa[i], fb[i], ih[i]) } }

EXPORT(transport)
void transport(int fld, f32 dt) {
  const f32 *a = F[cur][fld];
  f32 *b = F[1 - cur][fld];
  const int les = model == LES;
  for (int c = 0; c < n; c++) b[c] = a[c];
  if (!(mask >> fld & 1)) return;
  /* 확산: 값마다 다른 난류 프란틀 수 */
  f32 lam = fld < 3 || fld > 5 ? nu : nu / prl, s = fld < 3 ? 1.f : fld < 6 ? 1.f / 0.9f : 1.f;
  if (model == RNG && fld > 5) s = 1.393f;
  if (model == KE && fld == 7) s = 1.f / 1.3f;
  if (model == SST && fld > 5) s = fld == 6 ? 0.92f : 0.68f; /* 안쪽·바깥쪽 상수의 가운데 */
  for (int c = 0; c < n; c++) K[c] = lam + s * nut[c];
  f32 *o = tmp, *cf[5];
  for (int q = 0; q < 5; q++) cf[q] = tmp + (q + 1) * (nx + 16);
  for (int i = 0; i < nx - 1; i++) { cf[0][i] = i ? hx[i + 1] / hx[i] : 0; cf[1][i] = i < nx - 2 ? hx[i + 1] / hx[i + 2] : 0; cf[2][i] = 0.5f * dx[i] / hx[i + 1]; cf[3][i] = 0.5f * dx[i + 1] / hx[i + 1]; cf[4][i] = 1.f / hx[i + 1]; }
  f32 *R ax = tmp + 6 * (nx + 16);
  for (int i = 0; i < nx; i++) ax[i] = dt / dx[i];
  for (int k = 0; k < nz; k++) for (int j = 0; j < ny; j++) {
    int c = nx * (j + ny * k);
    const f32 *x = a + c, *ka = K + c;
    f32 *R q = b + c;
    /* 앞 끝에서 하나 앞 값을 읽지만 계수가 0 이라 쓰이지 않는다 */
    if (nx > 1) {
      fluxv(o, U + (nx + 1) * (j + ny * k) + 1, x - 1, x, x + 1, x + 2, ka, ka + 1, cf[0], cf[1], cf[2], cf[3], cf[4], nx - 2, les);
      { int z = nx - 2; fluxv(o + z, U + (nx + 1) * (j + ny * k) + 1 + z, z ? x + z - 1 : x, x + z, x + z + 1, x + z + 1, ka + z, ka + z + 1, cf[0] + z, cf[1] + z, cf[2] + z, cf[3] + z, cf[4] + z, 1, les); }
      for (int i = 0; i < nx - 1; i++) q[i] -= o[i] * ax[i];
      for (int i = 0; i < nx - 1; i++) q[i + 1] += o[i] * ax[i + 1];
    }
    if (j < ny - 1) {
      f32 h = hy[j + 1], r1 = dt / dy[j], r2 = dt / dy[j + 1];
      flux(o, V + nx * (j + 1 + (ny + 1) * k), j ? x - nx : x, x, x + nx, j < ny - 2 ? x + 2 * nx : x + nx, ka, ka + nx, j ? h / hy[j] : 0, j < ny - 2 ? h / hy[j + 2] : 0, 0.5f * dy[j] / h, 0.5f * dy[j + 1] / h, 1.f / h, nx, les);
      if (shelves) { const f32 *s = shelf + nx * (j + 1 + (ny + 1) * k); for (int i = 0; i < nx; i++) o[i] = s[i] < 0 ? 0 : o[i]; }
      for (int i = 0; i < nx; i++) q[i] -= o[i] * r1;
      for (int i = 0; i < nx; i++) q[i + nx] += o[i] * r2;
    }
    if (k < nz - 1) {
      f32 h = hz[k + 1], r1 = dt / dz[k], r2 = dt / dz[k + 1];
      flux(o, W + c + nxy, k ? x - nxy : x, x, x + nxy, k < nz - 2 ? x + 2 * nxy : x + nxy, ka, ka + nxy, k ? h / hz[k] : 0, k < nz - 2 ? h / hz[k + 2] : 0, 0.5f * dz[k] / h, 0.5f * dz[k + 1] / h, 1.f / h, nx, les);
      for (int i = 0; i < nx; i++) q[i] -= o[i] * r1;
      for (int i = 0; i < nx; i++) q[i + nxy] += o[i] * r2;
    }
  }
}

/* 벽에 닿은 칸: 마찰(벽법칙)을 주고, 난류 모델이면 벽 옆 k 의 생성과 엡실론·오메가를 벽법칙으로 정한다 */
static void wallcell(int c, f32 d, int a, int b, f32 dt, f32 *acc) {
  f32 y = 0.5f * d, r;
  const f32 *k = F[cur][6];
  f32 ua_ = F[cur][a][c], ub_ = F[cur][b][c], sp = SQRT(ua_ * ua_ + ub_ * ub_);
  if (model == LAMINAR) r = nu / y;
  else if (model == ZERO) { f32 q = SQRT(F[cur][0][c] * F[cur][0][c] + F[cur][1][c] * F[cur][1][c] + F[cur][2][c] * F[cur][2][c]); r = (nu + 0.03874f * q * y) / y; }
  else {
    f32 us;
    if (model == LES) { us = 0.05f * sp + 1e-6f; for (int i = 0; i < 4; i++) us = KAP * sp / lnf(9.f * MAX(us * y / nu, 11.25f)) + 1e-9f; r = MAX(us * us / (sp + 1e-9f), nu / y); }
    else {
      us = C14 * SQRT(MAX(k[c], 1e-12f));
      f32 yp = MAX(us * y / nu, 11.25f);
      r = us * KAP / lnf(9.f * yp);
      acc[0] += r * sp * us / (KAP * y); acc[1] += us * us * us / (KAP * y); acc[2] += 1.f; acc[3] += us / (0.3f * KAP * y); acc[4] = MAX(acc[4], 6.f * nu / (0.075f * y * y));
    }
  }
  r = 1.f / (1.f + dt * r / d);
  F[1 - cur][a][c] *= r; F[1 - cur][b][c] *= r;
}

EXPORT(sources)
void sources(f32 dt) {
  f32 **a = F[cur], **g = F[1 - cur];
  const f32 *u = a[0], *v = a[1], *w = a[2], *k0 = a[6], *e0 = a[7];
  int turb = model == KE || model == RNG || model == SST;
  f32 tall = 0; for (int j = 0; j < ny; j++) tall += dy[j];
  for (int c = 0; c < n; c++) {
    g[1][c] += dt * bg * (a[3][c] - tref);
    f32 r = 1.f / (1.f + 0.5f * dt * drag[c] * SQRT(u[c] * u[c] + v[c] * v[c] + w[c] * w[c]));
    g[0][c] *= r; g[1][c] *= r; g[2][c] *= r;
    g[3][c] = (g[3][c] + dt * (heat[c] + ua[c] * tw[c])) / (1.f + dt * ua[c]);
    g[4][c] += dt * wet[c]; g[5][c] += dt * gas[c];
  }
  for (int c = 0, z = 0; z < nz; z++) for (int j = 0; j < ny; j++) { for (int i = 0; i < nx; i++, c++) {
    const int deck = shelves && (SHUT(i, j, z) || SHUT(i, j + 1, z));
    int edge = i == 0 || i == nx - 1 || j == 0 || j == ny - 1 || deck || (!slipz && (z == 0 || z == nz - 1));
    f32 q[5] = {0, 0, 0, 0, 0};
    if (edge) {
      if (i == 0 || i == nx - 1) wallcell(c, dx[i], 1, 2, dt, q);
      if (j == 0 || j == ny - 1 || deck) wallcell(c, dy[j], 0, 2, dt, q);
      if (!slipz && (z == 0 || z == nz - 1)) wallcell(c, dz[z], 0, 1, dt, q);
    }
    if (!turb) continue;
    f32 k = MAX(k0[c], 1e-10f), e = MAX(e0[c], 1e-12f), P = nut[c] * S2[c], G = Gb[c], Gp = MAX(G, 0.f);
    if (edge) P = q[0] / q[2];
    f32 kn = g[6][c], en = g[7][c];
    if (model == SST) {
      f32 y = lw[c], sk = SQRT(k), cd;
      int s1 = j ? nx : 0, s2 = j < ny - 1 ? nx : 0, t1 = z ? nxy : 0, t2 = z < nz - 1 ? nxy : 0, x1 = i > 0, x2 = i < nx - 1;
      f32 ix = 1.f / ((x1 ? hx[i] : 0) + (x2 ? hx[i + 1] : 0) + 1e-20f), iy = 1.f / ((s1 ? hy[j] : 0) + (s2 ? hy[j + 1] : 0) + 1e-20f), iz = nz > 1 ? 1.f / ((t1 ? hz[z] : 0) + (t2 ? hz[z + 1] : 0) + 1e-20f) : 0;
      cd = (k0[c + x2] - k0[c - x1]) * (e0[c + x2] - e0[c - x1]) * ix * ix + (k0[c + s2] - k0[c - s1]) * (e0[c + s2] - e0[c - s1]) * iy * iy + (k0[c + t2] - k0[c - t1]) * (e0[c + t2] - e0[c - t1]) * iz * iz;
      cd *= 2.f * 0.856f / e;
      f32 arg = MIN(MAX(sk / (CMU * e * y), 500.f * nu / (y * y * e)), 4.f * 0.856f * k / (MAX(cd, 1e-10f) * y * y)); arg *= arg; arg *= arg;
      f32 f1 = arg > 3.f ? 1.f : th(arg), be = f1 * 0.075f + (1.f - f1) * 0.0828f, al = f1 * 0.5556f + (1.f - f1) * 0.44f;
      P = MIN(P, 10.f * CMU * k * e);
      kn = (kn + dt * (P + Gp)) / (1.f + dt * (CMU * e + (Gp - G) / k));
      f32 src = al * (MIN(S2[c], 10.f * CMU * e * k / MAX(nut[c], 1e-9f)) + Gp / MAX(nut[c], 1e-9f)) + (1.f - f1) * MAX(cd, 0.f);
      en = (en + dt * src) / (1.f + dt * (be * e + (1.f - f1) * MAX(-cd, 0.f) / e));
      if (edge) { f32 lg = q[3] / q[2]; en = SQRT(lg * lg + q[4] * q[4]); }
      en = MAX(en, 1e-6f);
    } else {
      f32 c1 = 1.44f, c2 = 1.92f, r = e / k;
      if (model == RNG) { f32 et = SQRT(S2[c]) / r; c1 = 1.42f; c2 = 1.68f + 0.0845f * et * et * et * (1.f - et / 4.38f) / (1.f + 0.012f * et * et * et); }
      kn = (kn + dt * (P + Gp)) / (1.f + dt * (r + (Gp - G) / k));
      en = (en + dt * (c1 * r * (P + Gp) + MAX(-c2, 0.f) * r * e)) / (1.f + dt * MAX(c2, 0.f) * r);
      if (edge) en = q[1] / q[2];
      { f32 q = MAX(kn, 1e-9f); en = MAX(en, C34 * q * SQRT(q) / (0.5f * tall)); } /* 소용돌이는 방 높이의 절반보다 클 수 없다 (엡실론이 0 에 가까워 점성이 터지는 것을 막는다) */
    }
    g[6][c] = MAX(kn, 1e-9f); g[7][c] = en;
  } }
}

static void mul(const f32 *R C, const f32 *R s, f32 *R d, int m, int w) {
  for (int j = 0; j < m; j++) {
    f32 *R o = d + j * w;
    const f32 *R e = C + j * m;
    for (int i = 0; i < w; i++) o[i] = 0;
    int q = 0;
    for (; q + 3 < m; q += 4) { const f32 *R x = s + q * w; f32 a = e[q], b = e[q + 1], c = e[q + 2], g = e[q + 3]; for (int i = 0; i < w; i++) o[i] += a * x[i] + b * x[i + w] + c * x[i + 2 * w] + g * x[i + 3 * w]; }
    for (; q < m; q++) { const f32 *R x = s + q * w; f32 a = e[q]; for (int i = 0; i < w; i++) o[i] += a * x[i]; }
  }
}

EXPORT(diverge)
void diverge(f32 s) {
  for (int k = 0, c = 0; k < nz; k++) for (int j = 0; j < ny; j++) {
    const f32 *u = U + (nx + 1) * (j + ny * k), *v = V + nx * (j + (ny + 1) * k);
    f32 iy = s / dy[j], iz = s / dz[k];
    for (int i = 0; i < nx; i++, c++) rhs[c] = (u[i + 1] - u[i]) * s / dx[i] + (v[nx + i] - v[i]) * iy + (W[c + nxy] - W[c]) * iz;
  }
}

/* 라플라시안 x = r (벽에서 기울기 0): 폭·높이는 고유벡터로, 길이는 삼중대각으로 정확히 푼다 */
static void lapsolve(const f32 *r, f32 *x) {
  for (int k = 0; k < nz; k++) mul(Fy, r + nxy * k, aux + nxy * k, ny, nx);
  mul(Fz, aux, x, nz, nxy);
  double *cp = line, *dp = line + nx;
  for (int k = 0; k < nz; k++) for (int j = 0; j < ny; j++) {
    f32 *q = x + nx * (j + ny * k);
    double lam = ey[j] + ez[k], c = 0, d = 0;
    int zero = !j && !k;
    for (int i = 0; i < nx; i++) {
      double lo = i ? 1. / ((double)hx[i] * dx[i]) : 0, hi = i < nx - 1 ? 1. / ((double)hx[i + 1] * dx[i]) : 0, m = 1 / (lam - lo - hi - (zero && !i ? 1. / ((double)dx[0] * dx[0]) : 0) - lo * c);
      cp[i] = c = hi * m; dp[i] = d = (q[i] - lo * d) * m;
    }
    for (int i = nx - 1; i >= 0; i--) { d = i < nx - 1 ? dp[i] - cp[i] * d : dp[i]; q[i] = (f32)d; }
  }
  mul(Bz, x, aux, nz, nxy);
  for (int k = 0; k < nz; k++) mul(By, aux + nxy * k, x + nxy * k, ny, nx);
}

/* o = 발산(beta · 기울기 x) */
static void lap(const f32 *R x, f32 *R o) {
  for (int k = 0; k < nz; k++) for (int j = 0; j < ny; j++) {
    int c = nx * (j + ny * k), f = nx * (j + (ny + 1) * k), a = j ? nx : 0, b = j < ny - 1 ? nx : 0, d = k ? nxy : 0, e = k < nz - 1 ? nxy : 0;
    f32 ya = 1.f / (hy[j] * dy[j]), yb = 1.f / (hy[j + 1] * dy[j]), za = 1.f / (hz[k] * dz[k]), zb = 1.f / (hz[k + 1] * dz[k]);
    const f32 *R v = x + c, *R b1 = beta + f, *R b2 = beta + f + nx;
    f32 *R q = o + c;
    for (int i = 0; i < nx; i++) q[i] = b2[i] * (v[i + b] - v[i]) * yb - b1[i] * (v[i] - v[i - a]) * ya + (v[i + e] - v[i]) * zb - (v[i] - v[i - d]) * za;
    for (int i = 0; i < nx - 1; i++) { f32 g = (v[i + 1] - v[i]) / hx[i + 1]; q[i] += g / dx[i]; q[i + 1] -= g / dx[i + 1]; }
  }
}
static double dot(const f32 *a, const f32 *b) {
  double s = 0;
  for (int k = 0; k < nz; k++) for (int j = 0; j < ny; j++) { int c = nx * (j + ny * k); f32 t = 0; for (int i = 0; i < nx; i++) t += a[c + i] * b[c + i] * dx[i]; s += (double)t * dy[j] * dz[k]; }
  return s;
}

/* 면 속도의 발산을 없앤다. 층 바닥이 있으면 곧은 풀이를 앞처리로 쓰는 켤레기울기로 (막힌 면은 정확히 0) */
EXPORT(project)
int project(f32 dt) {
  f32 *a = F[1 - cur][0], *b = F[1 - cur][1], *e = F[1 - cur][2];
  int its = 0;
  for (int k = 0; k < nz; k++) for (int j = 0; j < ny; j++) { int c = nx * (j + ny * k); f32 *u = U + (nx + 1) * (j + ny * k); for (int i = 1; i < nx; i++) u[i] = (a[c + i - 1] * dx[i] + a[c + i] * dx[i - 1]) / (dx[i] + dx[i - 1]); }
  for (int k = 0; k < nz; k++) for (int j = 1; j < ny; j++) {
    int c = nx * (j + ny * k);
    f32 *v = V + nx * (j + (ny + 1) * k), t = dy[j - 1] / (dy[j] + dy[j - 1]), *s = shelf + nx * (j + (ny + 1) * k), *g = beta + nx * (j + (ny + 1) * k);
    if (shelves) for (int i = 0; i < nx; i++) { f32 r = s[i] < 0 ? 0 : 1.f / (1.f + dt * s[i] * ABS(v[i])); v[i] = (b[c + i - nx] * (1.f - t) + b[c + i] * t) * r; g[i] = r; }
    else for (int i = 0; i < nx; i++) v[i] = b[c + i - nx] * (1.f - t) + b[c + i] * t;
  }
  /* 막힌 판에 닿은 칸: 판이 그 면의 세로 속도를 모두 받아 낸다. 위아래가 다 막힌 칸은 세로로 움직이지 않는다 */
  if (shelves) for (int k = 0; k < nz; k++) for (int j = 0; j < ny; j++) { f32 *v = b + nx * (j + ny * k); for (int i = 0; i < nx; i++) { int lo = j && SHUT(i, j, k), hi = j < ny - 1 && SHUT(i, j + 1, k); if (lo || hi) v[i] *= (lo && hi) || (lo && j == ny - 1) || (hi && !j) ? 0 : 0.5f; } }
  for (int k = 1; k < nz; k++) { f32 t = dz[k - 1] / (dz[k] + dz[k - 1]); for (int c = nxy * k; c < nxy * (k + 1); c++) W[c] = e[c - nxy] * (1.f - t) + e[c] * t; }
  diverge(1.f / dt);
  if (!shelves) lapsolve(rhs, p);
  else {
    /* 앞 걸음의 압력에서 시작 */
    lap(p, qq);
    for (int c = 0; c < n; c++) rhs[c] -= qq[c];
    double rz = 0, stop = 1e-8 / ((double)dt * dt), vol = 0;
    for (int c = 0; c < n; c++) dd[c] = 0;
    for (int i = 0; i < nx; i++) vol += dx[i];
    { double y = 0, z = 0; for (int j = 0; j < ny; j++) y += dy[j]; for (int k = 0; k < nz; k++) z += dz[k]; vol *= y * z; }
    for (; its < 40; its++) {
      if (dot(rhs, rhs) / vol < stop) break; /* 남은 발산의 제곱평균 1e-4 /s */
      lapsolve(rhs, zz);
      double nw = dot(rhs, zz), be = its ? nw / rz : 0;
      rz = nw;
      for (int c = 0; c < n; c++) dd[c] = zz[c] + (f32)be * dd[c];
      lap(dd, qq);
      f32 al = (f32)(rz / dot(dd, qq));
      for (int c = 0; c < n; c++) { p[c] += al * dd[c]; rhs[c] -= al * qq[c]; }
    }
  }
  for (int k = 0; k < nz; k++) for (int j = 0; j < ny; j++) { int c = nx * (j + ny * k); f32 *u = U + (nx + 1) * (j + ny * k), last = 0; for (int i = 0; i < nx; i++) { f32 d = i < nx - 1 ? dt * (p[c + i + 1] - p[c + i]) / hx[i + 1] : 0; if (i < nx - 1) u[i + 1] -= d; a[c + i] -= 0.5f * (d + last); last = d; } }
  for (int k = 0; k < nz; k++) for (int j = 1; j < ny; j++) { int c = nx * (j + ny * k), f = nx * (j + (ny + 1) * k); f32 *v = V + f, t = dt / hy[j]; for (int i = 0; i < nx; i++) { f32 d = t * (p[c + i] - p[c + i - nx]) * (shelves ? beta[f + i] : 1.f); v[i] -= d; b[c + i] -= 0.5f * d; b[c + i - nx] -= 0.5f * d; } }
  for (int k = 1; k < nz; k++) { f32 t = dt / hz[k]; for (int c = nxy * k; c < nxy * (k + 1); c++) { f32 d = t * (p[c] - p[c - nxy]); W[c] -= d; e[c] -= 0.5f * d; e[c - nxy] -= 0.5f * d; } }
  cur = 1 - cur;
  return its;
}

EXPORT(average)
void average(f32 s) { for (int q = 0; q < NF; q++) { const f32 *a = F[cur][q]; f32 *m = M[q]; for (int c = 0; c < n; c++) m[c] += s * (a[c] - m[c]); } }
