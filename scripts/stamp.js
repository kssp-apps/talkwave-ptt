// Adds a version stamp to file links in index.html (served by GitHub Pages) and www/index.html (apps)
// so browsers never mix old and new files. The stamp is a hash of the files, so it changes with every code change.
const fs = require("fs");
const crypto = require("crypto");
const hash = crypto.createHash("sha256");
for (const f of ["styles.css", "config.js", "backend.js", "app.js"]) hash.update(fs.readFileSync(f));
const version = hash.digest("hex").slice(0, 10);
for (const file of ["index.html", "www/index.html"]) {
  const html = fs.readFileSync(file, "utf8").replace(/(href|src)="(styles\.css|config\.js|backend\.js|app\.js)(?:\?v=[^"]*)?"/g, `$1="$2?v=${version}"`);
  fs.writeFileSync(file, html);
}
console.log(`stamped ${version}`);
