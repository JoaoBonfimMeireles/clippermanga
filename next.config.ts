import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['better-sqlite3', 'sharp'],
  outputFileTracingRoot: import.meta.dirname,
  devIndicators: false,
};

export default nextConfig;
