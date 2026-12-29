import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const outDir = path.join(root, "dist-pages");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. Copy public/ assets
fs.cpSync(path.join(root, "public"), outDir, { recursive: true });

// 2. Copy seed/real-schemes.json
fs.mkdirSync(path.join(outDir, "seed"), { recursive: true });
fs.copyFileSync(
  path.join(root, "seed", "real-schemes.json"),
  path.join(outDir, "seed", "real-schemes.json")
);

// 3. Copy browser-pure compiled TypeScript modules from dist/
fs.mkdirSync(path.join(outDir, "lib"), { recursive: true });
for (const mod of ["types.js", "solver.js", "sampleSchemes.js", "profileValidator.js"]) {
  fs.copyFileSync(path.join(root, "dist", mod), path.join(outDir, "lib", mod));
}

// 4. Copy static API shim
fs.copyFileSync(
  path.join(root, "scripts", "static-api.js"),
  path.join(outDir, "static-api.js")
);

// 5. Rewrite root-relative paths in index.html & app.js so GitHub Pages /HaqDaar/ subpath resolves cleanly
const indexPath = path.join(outDir, "index.html");
let indexHtml = fs.readFileSync(indexPath, "utf8");
indexHtml = indexHtml
  .replaceAll('href="/styles.css"', 'href="./styles.css"')
  .replaceAll('src="/images/', 'src="./images/')
  .replace(
    '<script type="module" src="/app.js"></script>',
    '<script type="module" src="./static-api.js"></script>\n  <script type="module" src="./app.js"></script>'
  );
fs.writeFileSync(indexPath, indexHtml, "utf8");

const appPath = path.join(outDir, "app.js");
let appJs = fs.readFileSync(appPath, "utf8");
appJs = appJs.replace('import { TRANSLATIONS } from "/i18n.js";', 'import { TRANSLATIONS } from "./i18n.js";');
fs.writeFileSync(appPath, appJs, "utf8");

// 6. Disable Jekyll processing on GitHub Pages
fs.writeFileSync(path.join(outDir, ".nojekyll"), "", "utf8");

console.log(`Built GitHub Pages bundle in ${outDir}`);
