// Builds public/index.html from ui/: the clay-tables stylesheet + icons (same design system as SEO
// Explorer), shared helpers (base.js: formatting, drawer, virtualized grid) and this app's pages.
import { readFileSync, writeFileSync } from "node:fs";
const r = (f) => readFileSync(new URL(`./ui/${f}`, import.meta.url), "utf8");
// A "</script>" inside the page's JavaScript would end the inline script early and break the whole page.
for (const f of ["icons.js", "base.js", "app.js", "geo.js"]) if (/<\/script/i.test(r(f))) throw new Error(`ui/${f} contains "</script>": write it as "<\\/script>"`);
const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>AI Search</title>
<style>
${r("clay.css")}
${r("extra.css")}
${r("app.css")}
</style>
</head>
<body>
${r("body.html")}
<script>
${r("icons.js")}
${r("base.js")}
${r("app.js")}
${r("geo.js")}
</script>
</body>
</html>
`;
writeFileSync(new URL("./public/index.html", import.meta.url), page);
console.log("public/index.html", page.length, "bytes");
