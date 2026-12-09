import type { NextConfig } from 'next';

// Host middleware (app / admin), the /api/v1 proxy, next-intl and Serwist arrive in P1-20 and P1-22.
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
};

export default nextConfig;
