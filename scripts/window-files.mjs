// Which files are the window's code, for both suites' coverage (vitest.config.ts
// and scripts/coverage.mjs): every JS or TS file in the repository except
// those in the folders below and the build's own config. So code in a new
// folder counts without anyone listing it.

const EXTENSIONS = ["js", "jsx", "ts", "tsx", "mjs", "cjs", "mts", "cts"];
/** Top-level folders that aren't the window: its tests, the tools, the Rust side and build output. */
const NOT_WINDOW_FOLDERS = ["node_modules", ".git", "test", "ui-test", "scripts", "src-tauri", "dist", "dist-ssr", "coverage"];
/** The build's own config, at the top of the repository. */
const CONFIG_FILES = ["vite.config.ts", "vitest.config.ts"];

/** Whether the folder at `path` (relative to the repository, with /) can't hold the window's code. */
export function isNotWindowFolder(path) {
  const parts = path.split("/");
  return NOT_WINDOW_FOLDERS.includes(parts[0]) || parts.includes("node_modules");
}

/** Whether the file at `path` (relative to the repository, with /) is the window's code. */
export function isWindowFile(path) {
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return EXTENSIONS.some((extension) => path.endsWith(`.${extension}`)) && !isNotWindowFolder(folder) && !CONFIG_FILES.includes(path);
}

/** vitest's coverage.include and coverage.exclude: the same files as isWindowFile. */
export const VITEST_COVERAGE_FILES = {
  include: [`**/*.{${EXTENSIONS.join(",")}}`],
  exclude: [...NOT_WINDOW_FOLDERS.map((folder) => `${folder}/**`), "**/node_modules/**", ...CONFIG_FILES],
};
