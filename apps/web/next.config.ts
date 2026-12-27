import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  webpack: (config, { webpack }) => {
    // Monaco ships its own older copy of dompurify, which npm overrides cannot reach.
    config.plugins.push(
      new webpack.NormalModuleReplacementPlugin(/^\.\/dompurify\/dompurify\.js$/, 'dompurify'),
    );
    return config;
  },
};

export default nextConfig;
