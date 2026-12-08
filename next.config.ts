import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Builds .next/standalone: a minimal server.js plus only the node_modules files the app uses, for the container image
  // (see Dockerfile).
  output: "standalone",
};

export default nextConfig;
