/**
 * electron-builder afterPack hook:
 *   - macOS: make the bundled Python interpreter executable and apply ad-hoc
 *     code signing (`codesign --force --deep --sign -`) when no Apple Developer
 *     certificate is configured, so Apple Silicon Macs can launch the bundle
 *     without "Code Signature Invalid" / damaged-app errors.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export default async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  const pythonBin = path.join(appPath, "Contents", "Resources", "backend", "python", "bin");

  if (fs.existsSync(pythonBin)) {
    for (const entry of fs.readdirSync(pythonBin)) {
      const full = path.join(pythonBin, entry);
      try {
        if (fs.lstatSync(full).isFile() || fs.lstatSync(full).isSymbolicLink()) {
          fs.chmodSync(full, 0o755);
        }
      } catch {
        /* best effort */
      }
    }
    console.log(`[afterPack] chmod +x ${path.relative(appPath, pythonBin)}`);
  }

  // Only ad-hoc sign when real Apple Developer signing is disabled/absent
  const hasRealIdentity =
    process.env.CSC_IDENTITY_AUTO_DISCOVERY !== "false" &&
    Boolean(process.env.CSC_LINK || process.env.CSC_NAME);
  if (hasRealIdentity) return;

  console.log(`[afterPack] ad-hoc signing ${appPath}`);
  const sign = spawnSync("codesign", ["--force", "--deep", "--sign", "-", appPath], {
    stdio: "inherit",
  });
  if (sign.error) throw sign.error;
  if (sign.status !== 0) {
    throw new Error(`codesign ad-hoc failed with exit code ${sign.status}`);
  }
  const verify = spawnSync("codesign", ["--verify", "--verbose=1", appPath], {
    stdio: "inherit",
  });
  if (verify.status !== 0) {
    throw new Error(`codesign verify failed with exit code ${verify.status}`);
  }
}
