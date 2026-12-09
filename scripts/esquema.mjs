// Extrae un "esquema" aproximado de cada tipo de diagrama para el editor visual.
//
// Fuentes:
//  1. Los fixtures YAML de dibu, parseados con el propio motor (dibu_parse): campos
//     observados por ruta (`system.zeta`, `forward[].label`), su clase de valor y ejemplos.
//  2. El código Rust de los renderizadores: claves leídas con `(b, "clave")` / `b.get("clave")`
//     (siguiendo llamadas a funciones auxiliares) y valores enumerados en `matches!`/`match`.
//     En los campos anidados (`disturbance[].from`), los `match` sobre `.get("clave")` de los
//     archivos del renderizador: sus brazos `Some("a")`, y el que comparte brazo con `None` es el
//     valor por defecto.
//
// Resultado: { tipo: { campos: { ruta: { k: [clases], ej: [valores], en?: [enum], def? } }, orden: [claves] } }
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const MAX_EJ = 14;

export function clase(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v === "object" ? "object" : typeof v;
}

function registrar(campos, ruta, v) {
  const c = (campos[ruta] ||= { k: [], ej: [] });
  const k = clase(v);
  if (!c.k.includes(k)) c.k.push(k);
  if (k !== "array" && k !== "object" && k !== "null") {
    if (!c.ej.some((x) => x === v) && c.ej.length < MAX_EJ && !(typeof v === "string" && v.length > 60)) c.ej.push(v);
  } else if (c.ej.length < 3 && !c.ej.some((x) => JSON.stringify(x) === JSON.stringify(v)) && JSON.stringify(v).length < 200) {
    c.ej.push(v);
  }
}

function recorrer(campos, ruta, v) {
  registrar(campos, ruta, v);
  if (Array.isArray(v)) for (const x of v) recorrer(campos, ruta + "[]", x);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) recorrer(campos, `${ruta}.${k}`, x);
}

/** Campos observados en los bloques de ejemplo. `parsear(texto)` devuelve la raíz JSON. */
export function desdeFixtures(textos, parsear) {
  const tipos = {};
  for (const texto of textos) {
    let raiz;
    try { raiz = parsear(texto); } catch { continue; }
    const lista = Array.isArray(raiz) ? raiz : raiz && Array.isArray(raiz.blocks) ? raiz.blocks : [raiz];
    for (const b of lista) {
      if (!b || typeof b !== "object" || typeof b.type !== "string") continue;
      const t = (tipos[b.type] ||= { campos: {}, orden: [] });
      for (const [k, v] of Object.entries(b)) {
        if (k === "type") continue;
        if (!t.orden.includes(k)) t.orden.push(k);
        recorrer(t.campos, k, v);
      }
    }
  }
  return tipos;
}

// ---------------------------------------------------------------- código fuente
function archivosRs(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) archivosRs(p, out);
    else if (n.endsWith(".rs")) out.push(p);
  }
  return out;
}

function cuerpoDesde(src, i) {
  const ini = src.indexOf("{", i);
  if (ini < 0) return "";
  let prof = 0;
  for (let j = ini; j < src.length; j++) {
    const ch = src[j];
    if (ch === '"') { // saltar literales de cadena
      j++;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      continue;
    }
    if (ch === "{") prof++;
    else if (ch === "}" && --prof === 0) return src.slice(ini, j + 1);
  }
  return src.slice(ini);
}

const VAR_BLOQUE = "(?:b|bloque|blk|item|it)";
const VAR_OBJ = "[a-z_][a-z0-9_]*";
const RE_CLAVE = new RegExp(`\\(\\s*&?${VAR_BLOQUE}\\s*,\\s*"([A-Za-z][A-Za-z0-9_]*)"`, "g");
const RE_GET = new RegExp(`${VAR_BLOQUE}\\s*\\.get\\(\\s*"([A-Za-z][A-Za-z0-9_]*)"`, "g");
const RE_LLAMADA = new RegExp(`\\b([a-z_][a-z0-9_]*)\\s*\\(\\s*(?:&?\\s*(?:mut\\s+)?c\\s*,\\s*)?&?${VAR_BLOQUE}\\b`, "g");

/** Constantes de literales de texto del archivo: `&[&str]` y `&[(&str, ...)]`. */
function constantesSlice(src) {
  const out = new Map();
  for (const m of src.matchAll(/\bconst\s+([A-Z_][A-Z0-9_]*)\s*:\s*&\[\s*&str\s*\]\s*=\s*&\[([^\]]+)\]/g)) {
    const vals = [...m[2].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
    if (vals.length > 1) out.set(m[1], vals);
  }
  for (const m of src.matchAll(/\bconst\s+([A-Z_][A-Z0-9_]*)\s*:\s*&\[\s*\(\s*&str\s*,[^)]+\)\s*\]\s*=\s*&\[([\s\S]*?)\];/g)) {
    const vals = [...m[2].matchAll(/\(\s*"([^"]*)"\s*,/g)].map((x) => x[1]);
    if (vals.length > 1) out.set(m[1], vals);
  }
  return out;
}

/** Mapa de funciones del archivo (nombre -> cuerpo `{ ... }`). */
function funcionesDe(src) {
  const out = new Map();
  for (const m of src.matchAll(/\bfn\s+([a-z_][a-z0-9_]*)\s*(?:<[^>]*>)?\s*\(/g)) {
    if (!out.has(m[1])) out.set(m[1], cuerpoDesde(src, m.index));
  }
  return out;
}

/**
 * Extrae los literales de texto de los brazos de un `match { ... }` (cuerpo con llaves) y el
 * valor por defecto si algún brazo comparte `None` sin guarda.
 * Si un brazo `Some(x) => helper(...)` delega a una función local que hace `match` de `&str`,
 * extrae también sus literales.
 */
function extraerMatch(cuerpo, fnsArchivo) {
  const valores = [];
  let def;
  const agregar = (v) => { if (v !== "" && !valores.includes(v)) valores.push(v); };
  // Recorrer sólo el nivel superior del `match` (profundidad 1) para no mezclar `match` internos.
  let prof = 0;
  let inicioLinea = 0;
  const lineas = [];
  for (let i = 0; i < cuerpo.length; i++) {
    const ch = cuerpo[i];
    if (ch === '"') {
      i++;
      while (i < cuerpo.length && cuerpo[i] !== '"') i += cuerpo[i] === "\\" ? 2 : 1;
      continue;
    }
    if (ch === "{") {
      if (prof === 0) inicioLinea = i + 1;
      prof++;
    } else if (ch === "}") {
      prof--;
      if (prof === 0) lineas.push(cuerpo.slice(inicioLinea, i));
    } else if (ch === "\n" && prof === 1) {
      lineas.push(cuerpo.slice(inicioLinea, i));
      inicioLinea = i + 1;
    }
  }
  for (const l of lineas) {
    const sep = l.indexOf("=>");
    if (sep < 0) continue;
    const izq = l.slice(0, sep);
    const der = l.slice(sep + 2);
    const tieneGuarda = /\bif\b/.test(izq);
    const [patron, guarda = ""] = tieneGuarda ? izq.split(/\bif\b/, 2) : [izq];
    // 1. Literales directos o dentro de `Some(...)`: `"a" | "b"`, `Some("a")`, `Some("a" | "b")`.
    const lits = [];
    for (const s of patron.matchAll(/Some\(\s*((?:"[^"]*"\s*\|?\s*)+)\)/g)) {
      for (const x of s[1].matchAll(/"([^"]*)"/g)) lits.push(x[1]);
    }
    if (!lits.length && /^\s*(?:"[^"]*"\s*\|?\s*)+$/.test(patron)) {
      for (const x of patron.matchAll(/"([^"]*)"/g)) lits.push(x[1]);
    }
    // 2. Guarda de igualdad: `Some(Value::String(v)) if v == "python_sequence"`.
    if (!lits.length && tieneGuarda && /\bString\(/.test(patron)) {
      for (const x of guarda.matchAll(/==\s*"([^"]*)"/g)) lits.push(x[1]);
    }
    for (const v of lits) agregar(v);
    if (/\bNone\b/.test(patron) && lits.length && !tieneGuarda) def ??= lits[0];
    // 3. Delegación en un helper local: `Some(k) => clase_de(&texto(k), ...)`.
    if (!lits.length && fnsArchivo && /\bSome\(\s*[a-z_][a-z0-9_]*\s*\)/.test(patron)) {
      const fnM = /^\s*([a-z_][a-z0-9_]*)\s*\(/.exec(der);
      if (fnM && fnsArchivo.has(fnM[1])) {
        const sub = fnsArchivo.get(fnM[1]);
        const mt = /\bmatch\s+[a-z_][a-z0-9_]*(?:\.[a-z_]+\(\))*\s*\{/.exec(sub);
        if (mt) {
          const r = extraerMatch(cuerpoDesde(sub, mt.index + mt[0].length - 1), null);
          for (const v of r.en) agregar(v);
        }
      }
    }
  }
  return { en: valores, def };
}

/** Extrae el valor por defecto de una expresión de lectura de clave (si es un literal string no vacío). */
function defaultDeExpr(expr) {
  const m1 = /\b(?:str_o|str_b)\s*\([^,]+,\s*"[^"]+"\s*,\s*"([^"]+)"\s*\)/.exec(expr);
  if (m1) return m1[1];
  const m2 = /\.unwrap_or\(\s*"([^"]+)"\s*\)/.exec(expr);
  if (m2) return m2[1];
  const m3 = /\.unwrap_or_else\(\s*\|\|\s*"([^"]+)"(?:\.to_string\(\)|\.into\(\))?\s*\)/.exec(expr);
  if (m3) return m3[1];
  const m4 = /None\s*(?:\|\s*Some\(Value::Null\))?\s*=>\s*"([^"]+)"/.exec(expr);
  if (m4) return m4[1];
  return undefined;
}

/** Registra un candidato `{ en, def }` en `destino[clave]` (deduplicando candidatos iguales). */
function registrarCandidato(destino, clave, en, def) {
  if (!en || en.length < 2) return;
  const lista = (destino[clave] ||= []);
  const firma = JSON.stringify(en);
  const existente = lista.find((x) => JSON.stringify(x.en) === firma);
  if (existente) {
    if (def !== undefined) existente.def ??= def;
  } else {
    lista.push(def !== undefined ? { en, def } : { en });
  }
}

/**
 * Extrae candidatos `{ clave: [{ en, def? }] }` desde un fragmento de código Rust.
 * Si `soloBloque` es true, sólo considera lecturas sobre `VAR_BLOQUE`.
 */
function extraerEnumsDeCuerpo(cuerpo, fnsArchivo, constsArchivo, soloBloque = false) {
  const objRe = soloBloque ? VAR_BLOQUE : VAR_OBJ;
  const out = {};

  // 1. opcion(obj, "clave", &["a", "b"], "defecto")
  for (const m of cuerpo.matchAll(new RegExp(`\\bopcion\\(\\s*&?${objRe}\\s*,\\s*"([A-Za-z][A-Za-z0-9_]*)"\\s*,\\s*&\\[([^\\]]*)\\]\\s*,\\s*"([^"]*)"`, "g"))) {
    const vals = [...m[2].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
    registrarCandidato(out, m[1], vals, m[3]);
  }

  // 2. match directo sobre `.get("clave")` o `str_opt/str_o/opt_texto/str_b/texto_opt(obj, "clave")`
  const reMatchDirecto = new RegExp(
    `\\bmatch\\s+([^{;]*?(?:(?:str_o|str_opt|opt_texto|str_b|texto_opt)\\s*\\(\\s*&?${objRe}\\s*,\\s*"([A-Za-z][A-Za-z0-9_]*)"|\\b${objRe}\\s*\\.get\\(\\s*"([A-Za-z][A-Za-z0-9_]*)"\\s*\\))[^{;]*)\\{`,
    "g",
  );
  for (const m of cuerpo.matchAll(reMatchDirecto)) {
    const clave = m[2] || m[3];
    const bloque = cuerpoDesde(cuerpo, m.index + m[0].length - 1);
    const r = extraerMatch(bloque, fnsArchivo);
    const def = r.def ?? defaultDeExpr(m[1]);
    const vals = def !== undefined && !r.en.includes(def) ? [def, ...r.en] : r.en;
    registrarCandidato(out, clave, vals, def);
  }

  // 3. `let var = ... (obj, "clave") ...;` / `let var = ... obj.get("clave") ...;`
  //    y `if let Some(Value::String(var)) = obj.get("clave")`
  const lecturas = [];
  const reLet = new RegExp(
    `\\blet\\s+(?:mut\\s+)?([a-z_][a-z0-9_]*)\\s*(?::[^=]+)?=\\s*([^;]*?(?:\\b(?:str_o|str_opt|opt_texto|str_b|texto_opt)\\s*\\(\\s*&?${objRe}\\s*,\\s*"([A-Za-z][A-Za-z0-9_]*)"|\\b${objRe}\\s*\\.get\\(\\s*"([A-Za-z][A-Za-z0-9_]*)"\\s*\\))[^;]*);`,
    "g",
  );
  for (const m of cuerpo.matchAll(reLet)) {
    lecturas.push({ v: m[1], expr: m[2], clave: m[3] || m[4], pos: m.index + m[0].length });
  }
  const reIfLet = new RegExp(
    `\\bif\\s+let\\s+Some\\(\\s*(?:Value::String\\(\\s*)?([a-z_][a-z0-9_]*)\\s*\\)?\\s*\\)\\s*=\\s*([^\\n{]*?\\b${objRe}\\s*\\.get\\(\\s*"([A-Za-z][A-Za-z0-9_]*)"\\s*\\)[^\\n{]*)`,
    "g",
  );
  for (const m of cuerpo.matchAll(reIfLet)) {
    lecturas.push({ v: m[1], expr: m[2], clave: m[3], pos: m.index + m[0].length });
  }

  for (const { v, expr, clave, pos } of lecturas) {
    const def = defaultDeExpr(expr);
    const resto = cuerpo.slice(pos, pos + 4000);
    // 3a. CONST.contains(&v...) o CONST.iter().find(|...| ... == v)
    if (constsArchivo) {
      const mc = new RegExp(`\\b([A-Z_][A-Z0-9_]*)\\.(?:contains\\(\\s*&?${v}(?:\\.[a-z_]+\\(\\))*\\s*\\)|iter\\(\\)\\.find\\([^\\n]*==\\s*${v}\\b)`).exec(resto);
      if (mc && constsArchivo.has(mc[1])) {
        const vals = [...constsArchivo.get(mc[1])];
        if (def && !vals.includes(def)) vals.unshift(def);
        registrarCandidato(out, clave, vals, def);
        continue;
      }
    }
    const valores = [];
    const agregar = (x) => { if (x !== "" && !valores.includes(x)) valores.push(x); };
    // 3b. matches!(v[.as_str()...], "a" | "b") (pueden haber varios seguidos sobre la misma var)
    const reMatches = new RegExp(`\\bmatches!\\(\\s*${v}(?:\\.[a-z_]+\\(\\))*\\s*,\\s*((?:(?:Some\\()?\\s*(?:"[^"]*"\\s*\\|?\\s*)+\\)?\\s*\\|?\\s*)+)`, "g");
    for (const mm of resto.matchAll(reMatches)) for (const x of mm[1].matchAll(/"([^"]*)"/g)) agregar(x[1]);
    // 3c. match v[.as_str()...] { ... } (sin truncar el cuerpo del match a 4000 chars)
    const mt = new RegExp(`\\bmatch\\s+${v}(?:\\.[a-z_]+\\(\\))*\\s*\\{`).exec(resto);
    let defMatch;
    if (mt) {
      const r = extraerMatch(cuerpoDesde(cuerpo, pos + mt.index + mt[0].length - 1), fnsArchivo);
      for (const x of r.en) agregar(x);
      defMatch = r.def;
    }
    const defFinal = def ?? defMatch;
    if (defFinal !== undefined && defFinal !== "" && valores.length > 0 && !valores.includes(defFinal)) {
      valores.unshift(defFinal);
    }
    if (valores.length > 1) registrarCandidato(out, clave, valores, defFinal || undefined);
  }

  // 4. Llamada a helper local pasando `obj.get("clave")` como primer argumento: `orden_bytes(b.get("endian"), ...)`
  if (fnsArchivo) {
    const reHelper = new RegExp(`\\b([a-z_][a-z0-9_]*)\\s*\\(\\s*${objRe}\\.get\\(\\s*"([A-Za-z][A-Za-z0-9_]*)"\\s*\\)`, "g");
    for (const m of cuerpo.matchAll(reHelper)) {
      const [, fnNombre, clave] = m;
      if (!fnsArchivo.has(fnNombre)) continue;
      const sub = fnsArchivo.get(fnNombre);
      const mt = /\bmatch\s+[a-z_][a-z0-9_]*(?:\.[a-z_]+\(\))*\s*\{/.exec(sub);
      if (!mt) continue;
      const r = extraerMatch(cuerpoDesde(sub, mt.index + mt[0].length - 1), null);
      if (r.en.length > 1) registrarCandidato(out, clave, r.en, r.def);
    }
  }

  // 5. match sobre campo de struct (`match cab.kind.as_str() { ... }`) cuando ese campo se leyó
  //    en el mismo cuerpo con el mismo nombre (`texto_opt(m, "kind")`, `m.get("kind")`, etc.).
  if (!soloBloque) {
    for (const m of cuerpo.matchAll(/\bmatch\s+[a-z_][a-z0-9_]*\.([a-z_][a-z0-9_]*)(?:\.as_str\(\)|\.as_deref\(\))*\s*\{/g)) {
      const clave = m[1];
      if (!new RegExp(`"${clave}"`).test(cuerpo)) continue;
      const r = extraerMatch(cuerpoDesde(cuerpo, m.index + m[0].length - 1), fnsArchivo);
      if (r.en.length > 1) registrarCandidato(out, clave, r.en, r.def);
    }
  }

  return out;
}

/** Parsea un literal numérico Rust (`1_000`, `-10.0`, `0.5`) o null si no es literal. */
function numLiteral(s) {
  const limpio = s.trim().replace(/_/g, "");
  if (!/^-?\d+(?:\.\d+)?$/.test(limpio)) return null;
  return { val: Number(limpio), esFloat: limpio.includes(".") };
}

/** Registra un rango candidato `{ min, max, int?, def? }` en `destino[clave]`. */
function registrarRango(destino, clave, min, max, entero, def) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return;
  const lista = (destino[clave] ||= []);
  const item = { min, max };
  if (entero) item.int = true;
  if (def !== undefined) item.def = def;
  const existente = lista.find((x) => x.min === min && x.max === max && !!x.int === !!entero);
  if (existente) {
    if (def !== undefined) existente.def ??= def;
  } else {
    lista.push(item);
  }
}

/**
 * Extrae rangos numéricos delimitados `{ clave: [{ min, max, int?, def? }] }` desde código Rust:
 *  - `entero_b(obj, "clave", def, min, max)`
 *  - `num_b/f64_opt/opt_num/numero(obj, "clave", ...).clamp(min, max)`
 *  - lectura de `"clave"` seguida de `(min..=max).contains(&var)`
 */
function extraerRangosDeCuerpo(cuerpo, soloBloque = false) {
  const objRe = soloBloque ? VAR_BLOQUE : VAR_OBJ;
  const out = {};

  // 1. entero_b(obj, "clave", def, min, max)
  const reEnteroB = new RegExp(
    `\\bentero_b\\s*\\(\\s*&?${objRe}\\s*,\\s*"([A-Za-z][A-Za-z0-9_]*)"\\s*,\\s*([^,]+),\\s*([^,]+),\\s*([^)]+)\\)`,
    "g",
  );
  for (const m of cuerpo.matchAll(reEnteroB)) {
    const lo = numLiteral(m[3]), hi = numLiteral(m[4]);
    if (!lo || !hi) continue;
    const def = numLiteral(m[2]);
    registrarRango(out, m[1], lo.val, hi.val, true, def ? def.val : undefined);
  }

  // 2. helper(obj, "clave", ...).clamp(min, max)
  const reClamp = new RegExp(
    `\\b(?:num_b|f64_opt|opt_num|numero|entero)\\s*\\(\\s*&?${objRe}\\s*,\\s*"([A-Za-z][A-Za-z0-9_]*)"[^;]*?\\.clamp\\(\\s*([^,]+),\\s*([^)]+)\\)`,
    "g",
  );
  for (const m of cuerpo.matchAll(reClamp)) {
    const lo = numLiteral(m[2]), hi = numLiteral(m[3]);
    if (!lo || !hi) continue;
    registrarRango(out, m[1], lo.val, hi.val, !lo.esFloat && !hi.esFloat);
  }

  // 2b. match obj.get("clave")... { Some(v) => ...clamp(min, max), None => def }
  const reMatchClamp = new RegExp(
    `\\bmatch\\s+${objRe}\\s*\\.get\\(\\s*"([A-Za-z][A-Za-z0-9_]*)"\\s*\\)[^{;]*\\{`,
    "g",
  );
  for (const m of cuerpo.matchAll(reMatchClamp)) {
    const bloque = cuerpoDesde(cuerpo, m.index + m[0].length - 1);
    const mc = /\.clamp\(\s*([^,]+),\s*([^)]+)\)/.exec(bloque);
    if (!mc) continue;
    const lo = numLiteral(mc[1]), hi = numLiteral(mc[2]);
    if (!lo || !hi) continue;
    const md = /\bNone\s*=>\s*(-?\d[\d_]*(?:\.\d+)?)/.exec(bloque);
    const def = md ? numLiteral(md[1]) : null;
    registrarRango(out, m[1], lo.val, hi.val, !lo.esFloat && !hi.esFloat, def ? def.val : undefined);
  }

  // 3. lectura de `"clave"` seguida de `(min..=max).contains(&var)` (en las líneas inmediatas)
  const reLectura = new RegExp(
    `(?:\\blet\\s+(?:Some\\(\\s*)?([a-z_][a-z0-9_]*)\\s*\\)?\\s*(?::[^=]+)?=\\s*[^;]*?(?:\\b(?:num_b|f64_opt|opt_num|entero|numero)\\s*\\(\\s*&?${objRe}\\s*,\\s*"([A-Za-z][A-Za-z0-9_]*)"|\\b${objRe}\\s*\\.get\\(\\s*"([A-Za-z][A-Za-z0-9_]*)"\\s*\\)))`,
    "g",
  );
  for (const m of cuerpo.matchAll(reLectura)) {
    const varIni = m[1];
    const clave = m[2] || m[3];
    const ventana = cuerpo.slice(m.index, m.index + 420);
    // Puede haber un paso intermedio: `let lv = numero(lv_val, ...)?;`
    const vars = new Set([varIni]);
    const paso = new RegExp(`\\blet\\s+(?:mut\\s+)?([a-z_][a-z0-9_]*)\\s*(?::[^=]+)?=\\s*[^;]*\\b${varIni}\\b`).exec(ventana);
    if (paso) vars.add(paso[1]);
    for (const v of vars) {
      const mc = new RegExp(`\\(\\s*(-?\\d[\\d_]*(?:\\.\\d+)?)\\s*\\.\\.=\\s*(-?\\d[\\d_]*(?:\\.\\d+)?)\\s*\\)\\.contains\\(\\s*&?${v}\\s*\\)`).exec(ventana);
      if (mc) {
        const lo = numLiteral(mc[1]), hi = numLiteral(mc[2]);
        if (lo && hi) registrarRango(out, clave, lo.val, hi.val, !lo.esFloat && !hi.esFloat);
        break;
      }
    }
  }

  return out;
}

/** Los enums de campos anidados de `src`: { clave: { en: [valores], def? } } (compatibilidad con pruebas). */
export function enumsAnidados(src) {
  const cands = extraerEnumsDeCuerpo(src, funcionesDe(src), constantesSlice(src), false);
  const out = {};
  for (const [k, lista] of Object.entries(cands)) {
    const e = { en: [] };
    for (const c of lista) {
      for (const v of c.en) if (!e.en.includes(v)) e.en.push(v);
      if (c.def !== undefined) e.def ??= c.def;
    }
    if (e.en.length > 1) out[k] = e;
  }
  return out;
}

export function desdeFuente(dirCrates) {
  if (!existsSync(dirCrates)) return {};
  const fns = new Map();
  const archivoDe = new Map();
  const fuentes = new Map();
  const fnsPorArchivo = new Map();
  const constsPorArchivo = new Map();
  const registros = [];
  for (const f of archivosRs(dirCrates)) {
    if (f.includes("/tests/") || f.includes("dibu-cli")) continue;
    let src = readFileSync(f, "utf8");
    const corte = src.search(/#\[cfg\(test\)\]/);
    if (corte >= 0) src = src.slice(0, corte);
    fuentes.set(f, src);
    const fa = funcionesDe(src);
    fnsPorArchivo.set(f, fa);
    constsPorArchivo.set(f, constantesSlice(src));
    for (const [nombre, cuerpo] of fa) {
      if (!fns.has(nombre)) {
        fns.set(nombre, cuerpo);
        archivoDe.set(nombre, f);
      }
    }
    for (const m of src.matchAll(/registrar\(\s*"([a-z_]+)"\s*,\s*((?:[a-z_][a-z0-9_]*::)*[a-z_][a-z0-9_]*)\s*\)/g)) {
      registros.push([m[1], m[2]]);
    }
    // Macro de dibu-comp/dibu-math: registrar_tipos!(reg, "heap" => estructuras::render_heap, …)
    for (const inv of src.matchAll(/registrar_tipos!\(\s*reg\s*,([^;]*?)\);/g)) {
      for (const m of inv[1].matchAll(/"([a-z_0-9]+)"\s*=>\s*((?:[a-z_][a-z0-9_]*::)*[a-z_][a-z0-9_]*)/g)) {
        registros.push([m[1], m[2]]);
      }
    }
    // Registros con closure: reg.registrar("tree", |c, b| envolver_tipo("tree", arbol(c, b)));
    for (const m of src.matchAll(/registrar\(\s*"([a-z_]+)"\s*,\s*\|/g)) {
      const fin = src.indexOf("reg.registrar", m.index + 10);
      const nombre = `__closure_${m[1]}`;
      const cuerpo = src.slice(m.index, fin < 0 ? src.indexOf("\n}", m.index) : fin);
      fns.set(nombre, cuerpo);
      archivoDe.set(nombre, f);
      registros.push([m[1], nombre]);
    }
  }

  /** Resuelve `modulo::fn` prefiriendo el archivo `modulo.rs` (evita colisiones en `render`). */
  const resolverFn = (ref, archActual) => {
    const partes = ref.split("::");
    const nombre = partes.pop();
    const mod = partes.pop();
    if (mod) {
      for (const [arch, fa] of fnsPorArchivo) {
        if ((arch.endsWith(`/${mod}.rs`) || arch.endsWith(`/${mod}/mod.rs`)) && fa.has(nombre)) {
          return { nombre, arch, cuerpo: fa.get(nombre) };
        }
      }
    }
    if (archActual && fnsPorArchivo.get(archActual)?.has(nombre)) {
      return { nombre, arch: archActual, cuerpo: fnsPorArchivo.get(archActual).get(nombre) };
    }
    if (fns.has(nombre)) return { nombre, arch: archivoDe.get(nombre), cuerpo: fns.get(nombre) };
    return null;
  };

  const tipos = {};
  for (const [tipo, fnRef] of registros) {
    const claves = new Set();
    const enums = {};
    const defs = {};
    const rangos = {};
    const vistos = new Set();
    const archivos = new Set();
    const llamadosExternos = new Set();
    const visitar = (ref, prof, archActual) => {
      if (prof > 4) return;
      const res = resolverFn(ref, archActual);
      if (!res) return;
      const claveVisita = `${res.arch}:${res.nombre}`;
      if (vistos.has(claveVisita)) return;
      vistos.add(claveVisita);
      const { arch, cuerpo } = res;
      archivos.add(arch);
      for (const re of [RE_CLAVE, RE_GET]) for (const m of cuerpo.matchAll(re)) claves.add(m[1]);
      // Enums de primer nivel del bloque en esta función
      const cands = extraerEnumsDeCuerpo(cuerpo, fnsPorArchivo.get(arch), constsPorArchivo.get(arch), true);
      for (const [k, lista] of Object.entries(cands)) {
        claves.add(k);
        const primero = lista[0];
        if (!enums[k]) enums[k] = primero.en;
        else for (const v of primero.en) if (!enums[k].includes(v)) enums[k].push(v);
        if (primero.def !== undefined) defs[k] ??= primero.def;
      }
      // Rangos numéricos de primer nivel del bloque en esta función
      for (const [k, lista] of Object.entries(extraerRangosDeCuerpo(cuerpo, true))) {
        claves.add(k);
        rangos[k] ??= lista[0];
        if (lista[0].def !== undefined) defs[k] ??= lista[0].def;
      }
      // Defaults de `let var = ... (b, "clave") ...;` aunque no tengan enum (p. ej. xLabel)
      for (const m of cuerpo.matchAll(new RegExp(`let\\s+(?:mut\\s+)?[a-z_][a-z0-9_]*\\s*(?::[^=]+)?=\\s*([^;]*?\\(\\s*&?${VAR_BLOQUE}\\s*,\\s*"([A-Za-z0-9_]+)"[^;]*);`, "g"))) {
        const d = defaultDeExpr(m[1]);
        if (d !== undefined) defs[m[2]] ??= d;
      }
      // Llamadas con `obj.get(...)` a funciones de otro módulo (p. ej. `chem::analito(b.get("analyte"))`)
      for (const m of cuerpo.matchAll(/\b((?:[a-z_][a-z0-9_]*::)?[a-z_][a-z0-9_]*)\s*\([^)]*\.get\(/g)) {
        const ext = resolverFn(m[1], arch);
        if (ext && ext.arch !== arch) llamadosExternos.add(ext);
      }
      for (const m of cuerpo.matchAll(RE_LLAMADA)) visitar(m[1], prof + 1, arch);
    };
    visitar(fnRef, 0, null);
    claves.delete("type");
    // Candidatos de enums y rangos anidados: del archivo del renderizador y de helpers externos llamados.
    const anidados = {};
    const rangosAnidados = {};
    const sumar = (cands) => {
      for (const [k, lista] of Object.entries(cands)) {
        for (const c of lista) registrarCandidato(anidados, k, c.en, c.def);
      }
    };
    const sumarRangos = (cands) => {
      for (const [k, lista] of Object.entries(cands)) {
        for (const c of lista) registrarRango(rangosAnidados, k, c.min, c.max, c.int, c.def);
      }
    };
    for (const a of archivos) {
      const srcA = fuentes.get(a) || "";
      sumar(extraerEnumsDeCuerpo(srcA, fnsPorArchivo.get(a), constsPorArchivo.get(a), false));
      sumarRangos(extraerRangosDeCuerpo(srcA, false));
    }
    for (const ext of llamadosExternos) {
      sumar(extraerEnumsDeCuerpo(ext.cuerpo, fnsPorArchivo.get(ext.arch), constsPorArchivo.get(ext.arch), false));
      sumarRangos(extraerRangosDeCuerpo(ext.cuerpo, false));
    }
    tipos[tipo] = { claves: [...claves], enums, defs, rangos, anidados, rangosAnidados };
  }
  return tipos;
}

/** Elige el candidato de enum más compatible con los ejemplos observados `ej`. */
function elegirCandidato(lista, ej) {
  if (!lista || !lista.length) return null;
  if (lista.length === 1) return lista[0];
  const strs = (ej || []).filter((x) => typeof x === "string");
  if (!strs.length) return null;
  let mejor = null, mejorPuntos = 0;
  for (const c of lista) {
    const puntos = strs.filter((s) => c.en.includes(s)).length;
    if (puntos > mejorPuntos) { mejorPuntos = puntos; mejor = c; }
  }
  return mejorPuntos > 0 ? mejor : null;
}

/** Elige el candidato de rango numérico compatible con los ejemplos `ej`. */
function elegirRango(lista, ej) {
  if (!lista || !lista.length) return null;
  const nums = (ej || []).filter((x) => typeof x === "number" && Number.isFinite(x));
  const compatibles = nums.length
    ? lista.filter((r) => nums.every((n) => n >= r.min && n <= r.max && (!r.int || Number.isInteger(n))))
    : lista;
  return compatibles.length === 1 ? compatibles[0] : null;
}

/** Combina ambas fuentes en el esquema final. */
export function construirEsquema(fixtures, fuente) {
  const out = {};
  for (const tipo of new Set([...Object.keys(fixtures), ...Object.keys(fuente)])) {
    const f = fixtures[tipo] || { campos: {}, orden: [] };
    const s = fuente[tipo] || { claves: [], enums: {}, defs: {}, rangos: {} };
    const campos = f.campos;
    for (const k of s.claves) campos[k] ||= { k: [], ej: [] };
    for (const [k, en] of Object.entries(s.enums)) campos[k].en = en;
    for (const [k, d] of Object.entries(s.defs)) campos[k].def = d;
    for (const [k, r] of Object.entries(s.rangos || {})) {
      const c = campos[k];
      if (!c || (c.k.length && !c.k.includes("number"))) continue;
      c.r = [r.min, r.max];
      if (r.int) c.int = true;
      if (!c.k.includes("number")) c.k.push("number");
    }
    // Un campo que es un objeto o una lista de objetos (`disturbance`) comparte las subclaves de
    // las dos formas: `disturbance.from` sale de `disturbance[].from` y al revés.
    for (const [ruta, c] of Object.entries({ ...campos })) {
      if (!(c.k.includes("object") && c.k.includes("array"))) continue;
      for (const [otra, x] of Object.entries({ ...campos })) {
        for (const [de, a] of [[`${ruta}[].`, `${ruta}.`], [`${ruta}.`, `${ruta}[].`]]) {
          if (otra.startsWith(de) && !otra.slice(de.length).includes(".") && !otra.slice(de.length).includes("[")) {
            const destino = a + otra.slice(de.length);
            campos[destino] ||= { k: [...x.k], ej: [...x.ej] };
          }
        }
      }
    }
    // Un campo anidado (`disturbance[].from`, `equipment[].kind`) toma los valores del candidato
    // compatible de `anidados`, y también uno de primer nivel que el código no lee del bloque con
    // un nombre conocido (el `sign` de un lazo de `block_diagram`).
    for (const [ruta, c] of Object.entries(campos)) {
      const k = /(?:^|[.\]])([A-Za-z0-9_]+)$/.exec(ruta)?.[1];
      const lista = k && (s.anidados || {})[k];
      if (!lista || c.en || (ruta === k && s.claves.includes(k))) continue;
      const a = elegirCandidato(lista, c.ej);
      if (!a) continue;
      c.en = [...a.en];
      if (a.def !== undefined && c.def === undefined) c.def = a.def;
    }
    // Rangos numéricos anidados (`equipment[].level`, `fields[].size`, `curves[].order`, …).
    for (const [ruta, c] of Object.entries(campos)) {
      if (c.r || (c.k.length && !c.k.includes("number"))) continue;
      const k = /(?:^|[.\]])([A-Za-z0-9_]+)$/.exec(ruta)?.[1];
      const lista = k && (s.rangosAnidados || {})[k];
      if (!lista || (ruta === k && s.claves.includes(k))) continue;
      const r = elegirRango(lista, c.ej);
      if (!r) continue;
      c.r = [r.min, r.max];
      if (r.int) c.int = true;
      if (r.def !== undefined && c.def === undefined) c.def = r.def;
    }
    // Si un campo ya tiene `en`, sumar los ejemplos de texto observados en los fixtures válidos
    // (p. ej. el valor por defecto tratado con `_ =>` o una rama `if ==` como `queue.variant`).
    for (const c of Object.values(campos)) {
      if (!c.en) continue;
      for (const x of c.ej || []) {
        if (typeof x === "string" && x !== "" && !c.en.includes(x)) c.en.push(x);
      }
    }
    const orden = [...f.orden, ...s.claves.filter((k) => !f.orden.includes(k))];
    if (!orden.includes("title")) orden.unshift("title");
    campos.title ||= { k: ["string"], ej: [] };
    out[tipo] = { campos, orden };
  }
  return out;
}
