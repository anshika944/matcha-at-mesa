import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", ".next-local-test/**", ".next-local-test-p3/**", ".next-local-test-p5/**", "out/**", "build/**", "next-env.d.ts", "reference/**", "scripts/**"]),
]);
