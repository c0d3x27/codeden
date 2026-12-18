/**
 * Coding vocabulary for dictation (§11.3): words speech models often mishear, spelled the way
 * developers write them, and the usual spelling of well-known packages.
 */

/** Terms that come up in any coding conversation, least important first. */
export const CODING_TERMS = [
  "README",
  "localhost",
  "stdout",
  "env",
  "regex",
  "async",
  "OAuth",
  "YAML",
  "JSON",
  "JSON-RPC",
  "WebSocket",
  "API",
  "SDK",
  "CLI",
  "CI",
  "GitHub",
  "repo",
  "rebase",
  "worktree",
  "PR",
  "pull request",
  "TypeScript",
  "npm",
  "npx",
  "pnpm",
];

/** How package names are written in prose. Packages not listed keep their own name. */
const KNOWN_PACKAGES: Record<string, string> = {
  react: "React",
  next: "Next.js",
  vite: "Vite",
  vitest: "Vitest",
  jest: "Jest",
  mocha: "Mocha",
  typescript: "TypeScript",
  zod: "Zod",
  zustand: "Zustand",
  redux: "Redux",
  "@reduxjs/toolkit": "Redux Toolkit",
  jotai: "Jotai",
  "@tanstack/react-query": "TanStack Query",
  "@tanstack/react-router": "TanStack Router",
  "@tanstack/react-table": "TanStack Table",
  "@tanstack/react-virtual": "TanStack Virtual",
  "drizzle-orm": "Drizzle",
  "drizzle-kit": "drizzle-kit",
  prisma: "Prisma",
  "@prisma/client": "Prisma",
  kysely: "Kysely",
  mongoose: "Mongoose",
  "better-sqlite3": "SQLite",
  pg: "Postgres",
  postgres: "Postgres",
  redis: "Redis",
  ioredis: "Redis",
  hono: "Hono",
  express: "Express",
  fastify: "Fastify",
  koa: "Koa",
  "@nestjs/core": "NestJS",
  "@trpc/server": "tRPC",
  graphql: "GraphQL",
  "@apollo/client": "Apollo",
  axios: "Axios",
  lodash: "Lodash",
  "date-fns": "date-fns",
  dayjs: "Day.js",
  electron: "Electron",
  "electron-builder": "electron-builder",
  "@tauri-apps/api": "Tauri",
  tailwindcss: "Tailwind CSS",
  "@biomejs/biome": "Biome",
  eslint: "ESLint",
  prettier: "Prettier",
  playwright: "Playwright",
  "@playwright/test": "Playwright",
  cypress: "Cypress",
  storybook: "Storybook",
  svelte: "Svelte",
  "@sveltejs/kit": "SvelteKit",
  vue: "Vue",
  nuxt: "Nuxt",
  astro: "Astro",
  "@remix-run/react": "Remix",
  "solid-js": "Solid",
  "@angular/core": "Angular",
  "@supabase/supabase-js": "Supabase",
  firebase: "Firebase",
  stripe: "Stripe",
  "next-auth": "NextAuth",
  "better-auth": "Better Auth",
  "@clerk/nextjs": "Clerk",
  "socket.io": "Socket.IO",
  ws: "WebSocket",
  three: "three.js",
  "framer-motion": "Framer Motion",
  motion: "Motion",
  "lucide-react": "Lucide",
  "@xterm/xterm": "xterm.js",
  codemirror: "CodeMirror",
  "@modelcontextprotocol/sdk": "MCP",
  "@anthropic-ai/sdk": "Anthropic SDK",
  openai: "OpenAI",
  turbo: "Turborepo",
  webpack: "webpack",
  esbuild: "esbuild",
  rollup: "Rollup",
  tsup: "tsup",
  tsdown: "tsdown",
  tsx: "tsx",
  "node-pty": "node-pty",
  // Python, Rust and Go
  django: "Django",
  flask: "Flask",
  fastapi: "FastAPI",
  pydantic: "Pydantic",
  sqlalchemy: "SQLAlchemy",
  pytest: "pytest",
  numpy: "NumPy",
  pandas: "pandas",
  torch: "PyTorch",
  tokio: "Tokio",
  serde: "Serde",
  axum: "Axum",
  clap: "clap",
  gin: "Gin",
  cobra: "Cobra",
};

/** Scopes whose packages share a brand name. */
const KNOWN_SCOPES: Record<string, string> = {
  "@radix-ui": "Radix",
  "@tanstack": "TanStack",
  "@codemirror": "CodeMirror",
  "@aws-sdk": "AWS SDK",
  "@google-cloud": "Google Cloud",
  "@azure": "Azure",
  "@octokit": "Octokit",
  "@sentry": "Sentry",
  "@vercel": "Vercel",
};

/** Package names too generic to help a speech model. */
const GENERIC = new Set([
  "core",
  "utils",
  "util",
  "types",
  "common",
  "shared",
  "server",
  "client",
  "test",
  "tests",
  "cli",
  "sdk",
  "api",
  "app",
  "web",
  "node",
  "react-dom",
  "dom",
  "config",
  "plugin",
  "diff",
  "yaml",
  "glob",
]);

/**
 * How a package is written in prose, and whether it is a well-known one (those make better
 * hints), or null when it isn't worth a hint (`@types/*`, generic names).
 */
export function packageTerm(name: string): { term: string; known: boolean } | null {
  const known = KNOWN_PACKAGES[name];
  if (known) return { term: known, known: true };
  if (name.startsWith("@types/")) return null;
  const scope = name.startsWith("@") ? name.split("/")[0] : undefined;
  if (scope) {
    const brand = KNOWN_SCOPES[scope] ?? KNOWN_PACKAGES[scope.slice(1)];
    if (brand) return { term: brand, known: true };
    return scope.length > 3 ? { term: scope.slice(1), known: false } : null;
  }
  return name.length >= 3 && !GENERIC.has(name) ? { term: name, known: false } : null;
}
