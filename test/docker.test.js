// A imagem Docker copia os arquivos do servidor um a um: um arquivo novo esquecido no
// Dockerfile derruba o container ao iniciar ("Cannot find module"), e o proxy responde 502.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

test("o Dockerfile copia todos os arquivos que o servidor carrega", () => {
  const dockerfile = fs.readFileSync(path.join(root, "Dockerfile"), "utf8");
  const copied = new Set(
    dockerfile
      .split("\n")
      .filter((line) => line.startsWith("COPY "))
      .flatMap((line) => line.slice(5).trim().split(/\s+/).slice(0, -1)),
  );
  assert.ok(copied.has("public"), "a pasta public vai inteira");
  // Segue os require("./...") a partir do server.js.
  const pending = ["server.js"];
  const needed = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (needed.has(file) || file.startsWith("public/")) continue;
    needed.add(file);
    const source = fs.readFileSync(path.join(root, file), "utf8");
    for (const [, target] of source.matchAll(/require\("\.\/([^"]+)"\)/g)) pending.push(target.endsWith(".js") ? target : `${target}.js`);
  }
  const missing = [...needed].filter((file) => !copied.has(file));
  assert.deepEqual(missing, [], `inclua no COPY do Dockerfile: ${missing.join(", ")}`);
});
