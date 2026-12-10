#!/usr/bin/env node
// Construye dist/index.html: un único archivo autocontenido (HTML + CSS + JS + WASM)
// que funciona abierto directamente desde el disco (file://) o en cualquier hosting estático.
//
// Uso: node scripts/build.mjs [--sin-cargo]
//   DIBU_DIR  ruta al repositorio dibu (por defecto ../dibu), de donde se toman los ejemplos.
//   PLANTUML_DIR  paquete @plantuml/core (por defecto node_modules/@plantuml/core, `npm ci`).
//                 Sin él, el editor se construye igual pero no dibuja los bloques PlantUML.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { construirEsquema, desdeFixtures, desdeFuente } from "./esquema.mjs";

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dibu = resolve(process.env.DIBU_DIR || join(raiz, "..", "dibu"));
const web = join(raiz, "web");
const dist = join(raiz, "dist");
const objetivo = "wasm32-unknown-unknown";
// El motor (crate dibu-wasm) vive en dibu; se compila con su propio directorio target.
const destino = join(dibu, "target");
const wasmRuta = join(destino, objetivo, "wasm", "dibu_wasm.wasm");

if (!process.argv.includes("--sin-cargo")) {
  console.log("· compilando motor dibu → WebAssembly");
  const args = ["build", "--profile", "wasm", "-p", "dibu-wasm", "--target", objetivo];
  execFileSync("cargo", [...args, "--manifest-path", join(dibu, "Cargo.toml"), "--target-dir", destino], {
    stdio: "inherit",
  });
}
if (!existsSync(wasmRuta)) {
  console.error(`No existe ${wasmRuta}. ¿Está instalado el target ${objetivo}?`);
  process.exit(1);
}

let wasm = readFileSync(wasmRuta);
try {
  // wasm-opt (binaryen) es opcional: si está, reduce el tamaño.
  const tmp = join(dist, "dibu.opt.wasm");
  mkdirSync(dist, { recursive: true });
  execFileSync("wasm-opt", ["-Os", "--enable-bulk-memory", "--enable-nontrapping-float-to-int", "--enable-sign-ext", "--enable-mutable-globals", wasmRuta, "-o", tmp], { stdio: "ignore" });
  wasm = readFileSync(tmp);
  console.log("· wasm-opt aplicado");
} catch {
  /* sin wasm-opt */
}

mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, "dibu.wasm"), wasm); // lo usan las pruebas (smoke, yaml-roundtrip)

const leer = (p) => readFileSync(p, "utf8");

// Esquema de campos por tipo (fixtures parseados con el propio motor + código fuente de dibu).
function instanciaWasm() {
  const ex = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports;
  const leer = (n) => JSON.parse(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, ex.dibu_out_ptr(), n)));
  const parsear = (t) => {
    const b = new TextEncoder().encode(t);
    const p = ex.dibu_alloc(b.length);
    new Uint8Array(ex.memory.buffer, p, b.length).set(b);
    const r = leer(ex.dibu_parse(p, b.length));
    if (r.error) throw new Error(r.error);
    return r.root;
  };
  const tipos = leer(ex.dibu_types());
  return { parsear, tipos };
}
const motor = instanciaWasm();

function esquema() {
  const textos = ["diagramas_control.yaml", "diagramas_cs.yaml", "diagramas_quimica.yaml", "diagramas_comp.yaml", "diagramas_math.yaml", "kitchen_sink/kitchen_sink.yaml"]
    .map((f) => join(dibu, "fixtures", f))
    .filter(existsSync)
    .map((f) => readFileSync(f, "utf8"));
  const completo = construirEsquema(desdeFixtures(textos, motor.parsear), desdeFuente(join(dibu, "crates")));
  const admitidos = new Set(motor.tipos);
  const e = Object.fromEntries(Object.entries(completo).filter(([k]) => admitidos.has(k)));
  console.log(`· esquema: ${Object.keys(e).length} tipos`);
  return e;
}
const fixture = (rel) => {
  const p = join(dibu, "fixtures", rel);
  if (!existsSync(p)) {
    console.warn(`! no se encontró ${p}: el catálogo de ejemplos quedará vacío`);
    return "";
  }
  return leer(p);
};

// Completa el catálogo de kitchen_sink con los tipos del motor que aún sólo están en los
// fixtures por área (diagramas industriales y de seguridad/confiabilidad).
const AREAS_EXTRAS = {
  cause_effect: "DIAGRAMAS INDUSTRIALES",
  loop_diagram: "DIAGRAMAS INDUSTRIALES",
  single_line: "DIAGRAMAS INDUSTRIALES",
  fault_tree: "SEGURIDAD Y CONFIABILIDAD",
  attack_tree: "SEGURIDAD Y CONFIABILIDAD",
  ics_zone: "SEGURIDAD Y CONFIABILIDAD",
};

function catalogo() {
  const base = fixture("kitchen_sink/kitchen_sink.yaml");
  if (!base) return "";
  const existentes = new Set();
  try {
    const raiz = motor.parsear(base);
    const lista = Array.isArray(raiz) ? raiz : raiz?.blocks || [];
    for (const b of lista) if (b?.type) existentes.add(b.type);
  } catch { /* base inválida */ }
  const admitidos = new Set(motor.tipos);
  const porArea = new Map();
  let agregados = 0;
  for (const rel of ["diagramas_control.yaml", "diagramas_cs.yaml", "diagramas_quimica.yaml", "diagramas_comp.yaml", "diagramas_math.yaml"]) {
    const p = join(dibu, "fixtures", rel);
    if (!existsSync(p)) continue;
    const bloques = [];
    let actual = null;
    for (const l of leer(p).replace(/\r\n?/g, "\n").split("\n")) {
      if (/^-\s/.test(l)) {
        if (actual) bloques.push(actual.join("\n").trimEnd());
        actual = [l];
      } else if (actual && !/^#/.test(l)) {
        actual.push(l);
      }
    }
    if (actual) bloques.push(actual.join("\n").trimEnd());
    for (const txt of bloques) {
      const m = /^\s*(?:-\s+)?type:\s*["']?([A-Za-z0-9_]+)["']?/m.exec(txt);
      if (!m) continue;
      const tipo = m[1];
      if (!admitidos.has(tipo) || existentes.has(tipo)) continue;
      const area = AREAS_EXTRAS[tipo] || "DIAGRAMAS INDUSTRIALES";
      if (!porArea.has(area)) porArea.set(area, []);
      porArea.get(area).push(txt);
      agregados++;
    }
  }
  if (!agregados) return base;
  console.log(`· catálogo: +${agregados} ejemplos desde fixtures (${[...porArea.keys()].join(", ")})`);
  let salida = base.trimEnd();
  for (const [area, bloques] of porArea) {
    salida += `\n\n# === ${area} (${bloques.length} ejemplos) ===\n\n${bloques.join("\n\n")}`;
  }
  return salida + "\n";
}

// PlantUML compilado a JavaScript con TeaVM (@plantuml/core). Va comprimido con gzip y el editor
// lo descomprime y lo carga recién cuando aparece el primer bloque PlantUML, así no demora el
// arranque. `viz-global.js` es Graphviz (sin él, PlantUML usa su layout Smetana); `themes.js` y
// `openiconic.js` son los `!theme` y los íconos `<&…>`. Los emoji (1,8 MB) quedan afuera.
let avisoPlantuml = "";
function plantuml() {
  const dir = resolve(process.env.PLANTUML_DIR || join(raiz, "node_modules", "@plantuml", "core"));
  if (!existsSync(join(dir, "plantuml.js"))) {
    console.warn(`! no se encontró PlantUML en ${dir} (npm ci): los bloques PlantUML no se van a dibujar`);
    return null;
  }
  const gz = (f) => gzipSync(readFileSync(join(dir, f)), { level: 9 }).toString("base64");
  const { version } = JSON.parse(leer(join(dir, "package.json")));
  const p = { version, motor: gz("plantuml.js"), viz: gz("viz-global.js"), extras: ["themes.js", "openiconic.js"].map(gz) };
  // Los avisos de licencia van comprimidos con los scripts: se repiten legibles en el HTML.
  const cabeceraViz = /^\/\*![\s\S]*?\*\//.exec(leer(join(dir, "viz-global.js")));
  avisoPlantuml = `@plantuml/core ${version}: PlantUML y Viz.js, sin modificar.\n\n` +
    leer(join(dir, "LICENSE")) + "\n" + (cabeceraViz ? cabeceraViz[0].replace(/^\/\*!|\*\/$/g, "").trim() : "") +
    "\nViz.js: MIT. Graphviz: EPL-1.0 (https://graphviz.org/license/). Expat: MIT.";
  const total = p.motor.length + p.viz.length + p.extras.reduce((a, x) => a + x.length, 0);
  console.log(`· PlantUML ${version} (TeaVM): ${(total / 1024).toFixed(0)} KiB comprimido`);
  return p;
}

// JSON seguro para incrustar dentro de <script>.
const js = (v) =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16));
const wasmGz = gzipSync(wasm, { level: 9 }).toString("base64");
const datos = `window.DIBU = {
  wasmGz: ${js(wasmGz)},
  worker: ${js(leer(join(web, "worker.js")))},
  catalogo: ${js(catalogo())},
  markdown: ${js(fixture("kitchen_sink/kitchen_sink.md"))},
  esquema: ${js(esquema())},
  plantuml: ${js(plantuml())}
};`;

const sinCierre = (s) => s.replace(/<\/(script|style)/gi, "<\\/$1");
const comentario = (t) => (t ? `<!--\nComponentes de terceros incluidos en este archivo:\n\n${t.replace(/--/g, "- -")}\n-->\n` : "");
const html = leer(join(web, "index.html"))
  .replace("/*@ESTILO@*/", () => sinCierre(leer(join(web, "style.css"))))
  .replace("/*@DATOS@*/", () => datos)
  .replace("/*@APP@*/", () => sinCierre(["markdown.js", "plantuml.js", "fuentes.js", "visual.js", "asistente.js", "app.js"].map((f) => leer(join(web, f))).join("\n")));

mkdirSync(dist, { recursive: true });
const salida = join(dist, "index.html");
writeFileSync(salida, html.replace("<html", () => comentario(avisoPlantuml) + "<html"));
const kb = (n) => (n / 1024).toFixed(0) + " KiB";
console.log(`✓ ${salida} (${kb(statSync(salida).size)}, motor ${kb(wasm.length)} → ${kb(Buffer.byteLength(wasmGz))} gzip b64)`);

if (process.argv.includes("--sharded")) {
  const scriptShards = join(dibu, "scripts", "build_wasm_shards.mjs");
  if (!existsSync(scriptShards)) {
    console.error(`No se encontró ${scriptShards} en el repo dibu.`);
    process.exit(1);
  }
  const dirShards = join(dist, "shards");
  mkdirSync(dirShards, { recursive: true });
  console.log("· compilando shards WASM por familia (Fase 6)");
  execFileSync("node", [scriptShards, "--out-dir", dirShards], { cwd: dibu, stdio: "inherit" });
  const router = join(dibu, "crates", "dibu-wasm", "js", "router.mjs");
  if (existsSync(router)) copyFileSync(router, join(dirShards, "router.mjs"));
  const archivos = readdirSync(dirShards).filter((f) => f.endsWith(".wasm"));
  console.log(`✓ ${dirShards}: ${archivos.length} shards WASM + router.mjs`);
}
