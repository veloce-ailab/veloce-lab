import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = path.dirname(fileURLToPath(import.meta.url));
const all = process.argv.includes("--all");
if (all || (process.env.VELOCE_SERVER_NODE_PLATFORM || process.platform) === "win32") {
  const goArch = { x64: "amd64", arm64: "arm64", ia32: "386" };
  const targets = all ? Object.keys(goArch) : [process.env.VELOCE_SERVER_NODE_ARCH || process.arch];
  const output = path.join(packageDir, "dist");
  mkdirSync(output, { recursive: true });
  for (const arch of targets) {
    if (!goArch[arch]) throw Error("Unsupported Windows architecture: " + arch);
    execFileSync("go", ["build", "-trimpath", "-o", path.join(output, `appcontainer-${arch}.exe`), "."], {
      cwd: path.resolve(packageDir, "appcontainer"),
      env: { ...process.env, GOOS: "windows", GOARCH: goArch[arch], CGO_ENABLED: "0" },
      stdio: "inherit",
    });
  }
}
