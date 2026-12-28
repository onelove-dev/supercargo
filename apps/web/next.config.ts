import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@supercargo/sdk", "@supercargo/mcp"],
};

export default config;
