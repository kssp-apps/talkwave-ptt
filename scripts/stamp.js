// Adds a version stamp to file links in www/index.html so browsers never mix old and new files.
const fs = require("fs");
const file = "www/index.html";
const version = Date.now().toString(36);
const html = fs.readFileSync(file, "utf8").replace(/(href|src)="(styles\.css|config\.js|backend\.js|app\.js)(?:\?v=[^"]*)?"/g, `$1="$2?v=${version}"`);
fs.writeFileSync(file, html);
console.log(`stamped ${version}`);
