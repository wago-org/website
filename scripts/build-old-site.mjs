import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Last production revision before the dot-tile redesign.
const revision = "f06bd127589f5f403dac1053d56ae90e0d13c256";
const root = fileURLToPath(new URL("../", import.meta.url));
const files = [
  "index.html", "assets", "corpora", "data", "discord", "v1",
  "facts.md", "compatibility.md", "security.md", "benchmarks.md",
  "site.webmanifest", "llms.txt", "llms-full.txt",
];
const temp = await mkdtemp(join(tmpdir(), "wago-old-"));
const archive = join(temp, "site.tar");
const source = join(temp, "site");
const output = join(root, "dist", "old");

try {
  await mkdir(source);
  execFileSync("git", ["archive", "--output", archive, revision, "src", "tsconfig.json", ...files], { cwd: root });
  execFileSync("tar", ["-xf", archive, "-C", source]);

  const indexPath = join(source, "index.html");
  const index = await readFile(indexPath, "utf8");
  await writeFile(indexPath, index
    .replace(/\b(href|src)="\/(?!\/)/g, '$1="/old/')
    .replaceAll("https://wago.sh/assets/", "https://wago.sh/old/assets/")
    .replace('content="index, follow, max-image-preview:large, max-snippet:-1"', 'content="noindex, follow"'));

  const statsPath = join(source, "src", "stats.ts");
  const stats = await readFile(statsPath, "utf8");
  await writeFile(statsPath, stats.replace('"/data/stats.json"', '"/old/data/stats.json"'));

  const manifestPath = join(source, "site.webmanifest");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.start_url = "/old/";
  for (const icon of manifest.icons) icon.src = "/old" + icon.src;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 4) + "\n");

  execFileSync(process.execPath, [
    join(root, "node_modules", "typescript", "bin", "tsc"), "-p", join(source, "tsconfig.json"),
  ], { stdio: "inherit" });
  await mkdir(output, { recursive: true });
  for (const path of files) await cp(join(source, path), join(output, path), { recursive: true });
  console.log(`Archived website at /old/ from ${revision.slice(0, 7)}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
