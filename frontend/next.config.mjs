/** @type {import('next').NextConfig} */
const nextConfig = {
  // 정적 파일로 내보내 어떤 웹 서버/스토리지에서도 호스팅할 수 있게 한다.
  output: "export",
  trailingSlash: true,
  reactStrictMode: true,
  // GitHub Pages 처럼 하위 경로에 올릴 때만 (예: NEXT_PUBLIC_BASE_PATH=/demopage)
  ...(process.env.NEXT_PUBLIC_BASE_PATH ? { basePath: process.env.NEXT_PUBLIC_BASE_PATH } : {}),
  // 데모 빌드는 따로 (보통 빌드의 out/ 을 건드리지 않게)
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
};

export default nextConfig;
