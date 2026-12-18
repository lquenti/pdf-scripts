import { spawn } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  packageDir,
  parseSourceArgument,
  writeBookHtml,
} from "./book-output.ts";

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

class MissingProgram extends Error {
  constructor(program: string) {
    super(`${program} is not installed (command not found)`);
    this.name = "MissingProgram";
  }
}

async function main(): Promise<void> {
  const distDir = path.join(packageDir, "dist");
  const pdfPath = path.join(distDir, "algorithmica.pdf");
  const buildDir = path.join(distDir, "build");

  // A stale PDF must never survive a failed build.
  await rm(pdfPath, { force: true });

  const sourceDir = parseSourceArgument(process.argv.slice(2), "npm run build");
  await rm(buildDir, { recursive: true, force: true });
  await mkdir(buildDir, { recursive: true });

  const htmlPath = path.join(distDir, "book.html");
  const book = await writeBookHtml(sourceDir, distDir);
  if (!book) {
    fail("The source has errors; no PDF was written");
  }

  const figures = await runProgram(
    "uv",
    ["run", "--locked", "--script", "src/figures.py"],
    packageDir,
  );
  if (figures.code !== 0) {
    printOutput(figures);
    fail(`figures failed (exit code ${figures.code})`);
  }

  // LaTeX runs in dist/build and looks for figures/... next to it. A symlink
  // keeps the real path out of \includegraphics, where spaces would break it.
  await symlink("../figures", path.join(buildDir, "figures"));

  const metadataFiles = [
    `--metadata-file=${path.join(packageDir, "latex/metadata.yaml")}`,
  ];
  const revision = await sourceRevision(sourceDir);
  if (revision) {
    const revisionFile = path.join(buildDir, "source-revision.yaml");
    await writeFile(revisionFile, `source-revision: "${revision}"\n`, "utf8");
    metadataFiles.push(`--metadata-file=${revisionFile}`);
  }

  const texPath = path.join(buildDir, "algorithmica.tex");
  const pandocArgs = [
    "-f",
    "html",
    "-t",
    "latex",
    `--template=${path.join(packageDir, "latex/book.tex")}`,
    `--lua-filter=${path.join(packageDir, "latex/print.lua")}`,
    "--top-level-division=chapter",
    "--highlight-style=monochrome",
    ...metadataFiles,
    "-o",
    texPath,
    htmlPath,
  ];

  const pandoc = await runProgram("pandoc", pandocArgs, buildDir);
  if (pandoc.code !== 0) {
    printOutput(pandoc);
    fail(`pandoc failed (exit code ${pandoc.code})`);
  }

  const logPath = path.join(buildDir, "algorithmica.log");
  const latexmk = await runProgram(
    "latexmk",
    [
      "-lualatex",
      "-interaction=nonstopmode",
      "-halt-on-error",
      "algorithmica.tex",
    ],
    buildDir,
  );

  if (latexmk.code !== 0) {
    console.error(`LaTeX log: ${logPath}`);
    const log = await readFile(logPath, "utf8").catch(() => "");
    const errors = latexErrors(log);
    if (errors) {
      console.error(errors);
    } else {
      printOutput(latexmk);
    }
    fail(`latexmk failed (exit code ${latexmk.code})`);
  }

  await copyFile(path.join(buildDir, "algorithmica.pdf"), pdfPath);
  await warnAboutLog(logPath);
  console.log(`Wrote ${pdfPath}`);
}

/**
 * Short commit hash of the source, but only when the source directory is the
 * top level of its own checkout. A plain copy inside another repository must
 * not pick up that repository's revision.
 */
async function sourceRevision(sourceDir: string): Promise<string | undefined> {
  const topLevel = await gitOutput(sourceDir, ["rev-parse", "--show-toplevel"]);
  if (!topLevel) {
    return undefined;
  }

  const sourcePath = await canonicalPath(sourceDir);
  const topLevelPath = await canonicalPath(topLevel);
  if (!sourcePath || !topLevelPath || sourcePath !== topLevelPath) {
    return undefined;
  }

  return gitOutput(sourceDir, ["rev-parse", "--short", "HEAD"]);
}

async function canonicalPath(file: string): Promise<string | undefined> {
  try {
    return await realpath(file);
  } catch {
    return undefined;
  }
}

async function gitOutput(
  directory: string,
  args: string[],
): Promise<string | undefined> {
  try {
    const result = await run("git", ["-C", directory, ...args], packageDir);
    if (result.code !== 0) {
      return undefined;
    }
    return result.stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function runProgram(
  program: string,
  args: string[],
  directory: string,
): Promise<RunResult> {
  try {
    return await run(program, args, directory);
  } catch (error) {
    if (error instanceof MissingProgram) {
      fail(error.message);
    }
    throw error;
  }
}

function run(
  program: string,
  args: string[],
  directory: string,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd: directory,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        reject(new MissingProgram(program));
      } else {
        reject(error);
      }
    });
    child.once("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function printOutput(result: RunResult): void {
  if (result.stdout.trim()) {
    process.stderr.write(result.stdout);
  }
  if (result.stderr.trim()) {
    process.stderr.write(result.stderr);
  }
}

/** The `!` lines from a LaTeX log, each followed by a few context lines. */
function latexErrors(log: string): string {
  const lines = log.split(/\r?\n/);
  const output: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].startsWith("!")) {
      continue;
    }

    output.push(lines[index]);
    let shown = 0;
    for (let next = index + 1; next < lines.length && shown < 5; next += 1) {
      if (lines[next].startsWith("!")) {
        break;
      }
      output.push(lines[next]);
      shown += 1;
    }
    output.push("");
  }

  return output.join("\n").trim();
}

async function warnAboutLog(logPath: string): Promise<void> {
  const log = await readFile(logPath, "utf8").catch(() => undefined);
  if (!log) {
    return;
  }

  const seen = new Set<string>();
  for (const rawLine of log.split(/\r?\n/)) {
    if (
      !rawLine.includes("Missing character") &&
      !rawLine.includes("undefined")
    ) {
      continue;
    }

    const line = rawLine.trim();
    if (!line || seen.has(line)) {
      continue;
    }
    seen.add(line);
    console.warn(`Warning: ${line}`);
  }
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
