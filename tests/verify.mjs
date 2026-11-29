import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { extractZipEntry, listZipEntries } from "../tools/make-mv3.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "src");

let passed = 0;
function test(name, fn) {
  try {
    const res = fn();
    if (res && typeof res.then === "function") {
      return res
        .then(() => {
          passed += 1;
          console.log(`  [PASS] ${name}`);
        })
        .catch((err) => {
          console.error(`  [FAIL] ${name}`);
          throw err;
        });
    }
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    throw err;
  }
}

function collectJsFiles(dir) {
  const out = [];
  const skip = new Set(["node_modules", ".git", "dist"]);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectJsFiles(abs));
    } else if (entry.isFile() && /\.(m?js)$/.test(entry.name)) {
      // Excluye la librería externa minificada SheetJS.
      if (abs.endsWith(path.join("src", "lib", "xlsx.full.min.js"))) continue;
      out.push(abs);
    }
  }
  return out;
}

function assertPngDimensions(filePath, expectedWidth = null, expectedHeight = null) {
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(fs.existsSync(filePath), `Missing PNG file: ${filePath}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 26, `PNG too small: ${filePath}`);
  assert.ok(buf.subarray(0, 8).equals(pngSig), `${path.basename(filePath)} missing PNG signature`);
  assert.equal(buf.toString("ascii", 12, 16), "IHDR");
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  assert.ok(w > 0 && h > 0, `${path.basename(filePath)} must have positive dimensions`);
  if (expectedWidth !== null) {
    assert.equal(w, expectedWidth, `${path.basename(filePath)} width mismatch`);
  }
  if (expectedHeight !== null) {
    assert.equal(h, expectedHeight, `${path.basename(filePath)} height mismatch`);
  }
}

function assertValidZipPackage(zipPath) {
  assert.ok(fs.existsSync(zipPath), `Missing zip package: ${zipPath}`);
  const buf = fs.readFileSync(zipPath);
  assert.ok(buf.length > 1000, `Zip package too small: ${zipPath}`);
  assert.equal(buf.readUInt32LE(0), 0x04034b50, `Invalid ZIP local header signature: ${zipPath}`);
  const entries = listZipEntries(buf);
  assert.ok(entries.includes("manifest.json"), `Zip missing manifest.json: ${zipPath}`);
}

async function main() {
  console.log("Running ChalaScrape verification suite...\n");

  await test("Syntax check (node --check) for all first-party JS/MJS files in src/, tools/, and tests/", () => {
    const files = collectJsFiles(ROOT);
    assert.ok(files.length >= 20, `Expected at least 20 JS/MJS files, found ${files.length}`);
    for (const file of files) {
      execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    }
  });

  await test("Root directory layout matches ChalaDev standard (no legacy MV3 files in root)", () => {
    const forbiddenAtRoot = [
      "manifest.json",
      "background.js",
      "_locales",
      "content",
      "icons",
      "lib",
      "sidepanel",
      "scripts",
      "server",
      "test",
      "store/screenshots"
    ];
    for (const item of forbiddenAtRoot) {
      assert.equal(fs.existsSync(path.join(ROOT, item)), false, `Legacy item still present: ${item}`);
    }

    const requiredFiles = [
      "LICENSE.txt",
      "PRIVACY.md",
      "THIRD_PARTY_NOTICES.md",
      "README.md",
      "package.json",
      ".gitignore",
      "dist/version",
      "dist/README.md",
      "docs/README.md",
      ".github/workflows/build.yml",
      "tools/make-mv3.mjs",
      "tools/make-mv3.sh",
      "tools/make-clean.sh",
      "tools/generate-store-assets.mjs"
    ];
    for (const rel of requiredFiles) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing required project file: ${rel}`);
    }

    const privacyMd = fs.readFileSync(path.join(ROOT, "PRIVACY.md"), "utf8");
    assert.match(privacyMd, /Política de privacidad de ChalaScrape/i);
    assert.match(privacyMd, /ChalaScrape Privacy Policy/i);
    assert.match(privacyMd, /\|\s*`?sidePanel`?\s*\|/);
    assert.match(privacyMd, /\|\s*`?activeTab`?\s*\|/);
    assert.match(privacyMd, /\|\s*`?scripting`?\s*\|/);
    assert.match(privacyMd, /\|\s*`?storage`?\s*\|/);
  });

  await test("Manifest V3 permissions, entrypoints, and CSP compliance in src/", () => {
    const manifestPath = path.join(SRC, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.default_locale, "es");
    assert.deepEqual(manifest.permissions, ["sidePanel", "activeTab", "scripting", "storage"]);
    assert.equal(manifest.host_permissions, undefined);
    assert.equal(JSON.stringify(manifest).includes("<all_urls>"), false);
    assert.equal(manifest.side_panel?.default_path, "sidepanel/index.html");
    assert.equal(manifest.background?.service_worker, "background.js");

    assert.ok(fs.existsSync(path.join(SRC, manifest.side_panel.default_path)));
    assert.ok(fs.existsSync(path.join(SRC, manifest.background.service_worker)));
    assert.ok(fs.existsSync(path.join(SRC, "content/dom.js")));
    assert.ok(fs.existsSync(path.join(SRC, "content/detector.js")));
    assert.ok(fs.existsSync(path.join(SRC, "content/overlay.css")));
    assert.ok(fs.existsSync(path.join(SRC, "lib/xlsx.full.min.js")));
  });

  await test("Extension PNG icons exist in src/icons and match declared IHDR dimensions", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(SRC, "manifest.json"), "utf8"));
    for (const [sizeStr, relPath] of Object.entries(manifest.icons)) {
      const size = Number(sizeStr);
      assertPngDimensions(path.join(SRC, relPath), size, size);
    }
  });

  await test("i18n locales (es & en) parity, store length limits, and sidepanel coverage", () => {
    const es = JSON.parse(fs.readFileSync(path.join(SRC, "_locales/es/messages.json"), "utf8"));
    const en = JSON.parse(fs.readFileSync(path.join(SRC, "_locales/en/messages.json"), "utf8"));

    const esKeys = Object.keys(es).sort();
    const enKeys = Object.keys(en).sort();
    assert.deepEqual(esKeys, enKeys, "es and en locales must have identical keys");

    for (const key of esKeys) {
      assert.ok(es[key].message?.trim().length > 0, `es.${key} is empty`);
      assert.ok(en[key].message?.trim().length > 0, `en.${key} is empty`);
    }

    assert.ok(
      es.extDescription.message.length <= 132,
      `es.extDescription exceeds 132 chars (${es.extDescription.message.length})`
    );
    assert.ok(
      en.extDescription.message.length <= 132,
      `en.extDescription exceeds 132 chars (${en.extDescription.message.length})`
    );
    assert.ok(es.extName.message.length <= 45, `es.extName exceeds 45 chars`);
    assert.ok(en.extName.message.length <= 45, `en.extName exceeds 45 chars`);

    const html = fs.readFileSync(path.join(SRC, "sidepanel/index.html"), "utf8");
    const htmlKeys = [...html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)].map((m) => m[1]);
    for (const key of new Set(htmlKeys)) {
      assert.ok(key in es, `Missing es i18n key: ${key}`);
      assert.ok(key in en, `Missing en i18n key: ${key}`);
    }
  });

  await test("Build output (dist/), store packages (store/paquetes/*.zip), listings, and store PNGs", () => {
    const fileVersion = fs.readFileSync(path.join(ROOT, "dist", "version"), "utf8").trim();
    assert.ok(fileVersion.length > 0, "dist/version must not be empty");
    const targetVersion = (process.env.VERSION || "").trim() || fileVersion;

    const builtManifestPath = path.join(ROOT, "dist", "build", "ChalaScrape.chromium", "manifest.json");
    assert.ok(fs.existsSync(builtManifestPath), "Missing dist/build/ChalaScrape.chromium/manifest.json");
    const builtManifest = JSON.parse(fs.readFileSync(builtManifestPath, "utf8"));
    assert.equal(builtManifest.version, targetVersion);

    const chromiumZip = path.join(ROOT, "store", "paquetes", `ChalaScrape_${targetVersion}.chromium.zip`);
    const edgeZip = path.join(ROOT, "store", "paquetes", `ChalaScrape_${targetVersion}.edge.zip`);
    const firefoxZip = path.join(ROOT, "store", "paquetes", `ChalaScrape_${targetVersion}.firefox.zip`);
    assertValidZipPackage(chromiumZip);
    assertValidZipPackage(edgeZip);
    assertValidZipPackage(firefoxZip);

    const ffManifestBuf = extractZipEntry(fs.readFileSync(firefoxZip), "manifest.json");
    assert.ok(ffManifestBuf, "Missing manifest.json inside Firefox ZIP");
    const ffManifest = JSON.parse(ffManifestBuf.toString("utf8"));
    assert.equal(ffManifest.manifest_version, 3);
    assert.equal(ffManifest.version, targetVersion);
    assert.equal(ffManifest.browser_specific_settings?.gecko?.id, "chalascrape@chaladev.site");
    assert.equal(ffManifest.browser_specific_settings?.gecko?.strict_min_version, "140.0");
    assert.deepEqual(ffManifest.browser_specific_settings?.gecko?.data_collection_permissions, {
      required: ["none"]
    });
    assert.deepEqual(ffManifest.background?.scripts, ["background.js"]);
    assert.equal(ffManifest.background?.service_worker, undefined);
    assert.equal(ffManifest.sidebar_action?.default_panel, "sidepanel/index.html");
    assert.equal(ffManifest.side_panel, undefined);
    assert.equal(ffManifest.permissions?.includes("sidePanel"), false);
    assert.equal(ffManifest.minimum_chrome_version, undefined);

    for (const md of ["LISTING.md", "CHROME.md", "GUIA.md"]) {
      assert.ok(fs.existsSync(path.join(ROOT, "store", md)), `Missing store/${md}`);
    }

    assertPngDimensions(path.join(ROOT, "store", "icono-tienda-128.png"), 128, 128);
    assertPngDimensions(path.join(ROOT, "store", "logo-300x300.png"), 300, 300);
    assertPngDimensions(path.join(ROOT, "store", "promo-440x280.png"), 440, 280);
    assertPngDimensions(path.join(ROOT, "store", "destacada-1400x560.png"), 1400, 560);
    assertPngDimensions(path.join(ROOT, "store", "01-deteccion-tarjetas.png"), 1280, 800);
    assertPngDimensions(path.join(ROOT, "store", "02-tabla-detectada.png"), 1280, 800);
    assertPngDimensions(path.join(ROOT, "store", "03-plan-pro.png"), 1280, 800);
  });

  const unitSuites = [
    "tests/detector.test.mjs",
    "tests/paginate.test.mjs",
    "tests/types.test.mjs",
    "tests/templates.test.mjs",
    "tests/monetization.test.mjs",
    "tests/storage.test.mjs",
    "tests/export.test.mjs",
    "tests/scroll.test.mjs"
  ];

  for (const rel of unitSuites) {
    await test(`Unit suite: ${rel}`, () => {
      execFileSync(process.execPath, [path.join(ROOT, rel)], {
        cwd: ROOT,
        stdio: "pipe",
        env: process.env
      });
    });
  }

  console.log(`\nAll ${passed} verification checks passed successfully.`);
}

main().catch((err) => {
  console.error(err?.stderr ? err.stderr.toString("utf8") : err);
  process.exit(1);
});
