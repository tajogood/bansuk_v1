/* CFD 풀이기에서 시간이 가장 많이 드는 두 곳(수송, 압력)을 SIMD 로. 식은 components/vent/cfd.ts 머리말.
   고치면: node scripts/build-wasm.mjs  (clang 과 wasm-ld 가 있어야 한다. 만든 결과 components/vent/kernel.ts 를 함께 커밋) */
#define EXPORT(n) __attribute__((export_name(#n)))
typedef float f32;
#define R restrict

/* 한 줄의 면 흐름: van Leer 제한자를 쓴 2차 풍상 - 확산. xx,yy 는 한 칸 더 바깥 값 */
static inline void flux(f32 *R o, const f32 *vel, const f32 *xx, const f32 *x, const f32 *y, const f32 *yy, const f32 *ka, const f32 *kb, f32 r, f32 kd, int n) {
  for (int i = 0; i < n; i++) {
    f32 v = vel[i], d = y[i] - x[i], e = v >= 0 ? x[i] - xx[i] : yy[i] - y[i], m = e * d;
    f32 h = m > 0 ? m / (e + d + (e + d == 0 ? 1.f : 0.f)) : 0.f;
    f32 up = v >= 0 ? x[i] + h : y[i] - h;
    o[i] = v * r * up - kd * (ka[i] + kb[i]) * d;
  }
}

EXPORT(transport)
void transport(const f32 *a, f32 *b, const f32 *K, const f32 *U, const f32 *V, const f32 *W, f32 *tmp, int nx, int ny, int nz, f32 rx, f32 ry, f32 rz, f32 kx, f32 ky, f32 kz) {
  int nxy = nx * ny, n = nxy * nz;
  for (int c = 0; c < n; c++) b[c] = a[c];
  for (int k = 0; k < nz; k++)
    for (int j = 0; j < ny; j++) {
      int c = nx * (j + ny * k);
      const f32 *x = a + c, *u = U + (nx + 1) * (j + ny * k) + 1;
      f32 *o = tmp;
      flux(o + 1, u + 1, x, x + 1, x + 2, x + 3, K + c + 1, K + c + 2, rx, kx, nx - 3);
      f32 l0[1] = {x[0]}, r0[1] = {x[nx - 1]};
      flux(o, u, l0, x, x + 1, x + 2, K + c, K + c + 1, rx, kx, 1);
      flux(o + nx - 2, u + nx - 2, x + nx - 3, x + nx - 2, x + nx - 1, r0, K + c + nx - 2, K + c + nx - 1, rx, kx, 1);
      f32 *R q = b + c;
      for (int i = 0; i < nx - 1; i++) q[i] -= o[i];
      for (int i = 0; i < nx - 1; i++) q[i + 1] += o[i];
      if (j < ny - 1) {
        flux(o, V + nx * (j + 1 + (ny + 1) * k), j ? x - nx : x, x, x + nx, j < ny - 2 ? x + 2 * nx : x + nx, K + c, K + c + nx, ry, ky, nx);
        for (int i = 0; i < nx; i++) q[i] -= o[i];
        for (int i = 0; i < nx; i++) q[i + nx] += o[i];
      }
      if (k < nz - 1) {
        flux(o, W + c + nxy, k ? x - nxy : x, x, x + nxy, k < nz - 2 ? x + 2 * nxy : x + nxy, K + c, K + c + nxy, rz, kz, nx);
        for (int i = 0; i < nx; i++) q[i] -= o[i];
        for (int i = 0; i < nx; i++) q[i + nxy] += o[i];
      }
    }
}

/* d = C·s (또는 전치). m: 바꾸는 방향의 칸 수, w: 한 줄의 길이 */
static void mul(const f32 *R C, const f32 *R s, f32 *R d, int m, int w, int back) {
  for (int j = 0; j < m; j++) {
    f32 *R o = d + j * w;
    for (int i = 0; i < w; i++) o[i] = 0;
    int q = 0;
    for (; q + 3 < m; q += 4) {
      f32 e0 = back ? C[q * m + j] : C[j * m + q], e1 = back ? C[(q + 1) * m + j] : C[j * m + q + 1], e2 = back ? C[(q + 2) * m + j] : C[j * m + q + 2], e3 = back ? C[(q + 3) * m + j] : C[j * m + q + 3];
      const f32 *R p = s + q * w;
      for (int i = 0; i < w; i++) o[i] += e0 * p[i] + e1 * p[i + w] + e2 * p[i + 2 * w] + e3 * p[i + 3 * w];
    }
    for (; q < m; q++) { f32 e = back ? C[q * m + j] : C[j * m + q]; const f32 *R p = s + q * w; for (int i = 0; i < w; i++) o[i] += e * p[i]; }
  }
}

/* 라플라시안 p = r, 벽에서 기울기 0. ey, ez: 코사인 모양의 고윳값 */
EXPORT(poisson)
void poisson(f32 *r, f32 *a, f32 *p, const f32 *Cy, const f32 *Cz, const double *ey, const double *ez, double *cp, int nx, int ny, int nz, double ix2) {
  int nxy = nx * ny;
  double *dp = cp + nx;
  for (int k = 0; k < nz; k++) mul(Cy, r + nxy * k, a + nxy * k, ny, nx, 0);
  mul(Cz, a, p, nz, nxy, 0);
  for (int k = 0; k < nz; k++)
    for (int j = 0; j < ny; j++) {
      f32 *q = p + nx * (j + ny * k);
      double lam = ey[j] + ez[k], c = 0, d = 0;
      int zero = !j && !k;
      for (int i = 0; i < nx; i++) {
        double lo = i ? ix2 : 0, hi = i < nx - 1 ? ix2 : 0, m = 1 / (lam - lo - hi - (zero && !i ? ix2 : 0) - lo * c);
        cp[i] = c = hi * m; dp[i] = d = (q[i] - lo * d) * m;
      }
      for (int i = nx - 1; i >= 0; i--) { d = i < nx - 1 ? dp[i] - cp[i] * d : dp[i]; q[i] = (f32)d; }
    }
  mul(Cz, p, a, nz, nxy, 1);
  for (int k = 0; k < nz; k++) mul(Cy, a + nxy * k, p + nxy * k, ny, nx, 1);
}
