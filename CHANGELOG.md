# Changelog

Todos los cambios notables de este proyecto se documentan en este archivo.
Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/);
versiones según la política uniforme `<año-release.minor>` (`AAAA-L.M`).

## [2027-A.0] - 2026-12-02

Primera versión con registro de cambios; lo anterior está en el historial de git.

### Agregado

- **fuentes**: revisar el peso de la tipografía antes de aplicarla, con una advertencia sobre la memoria (`ee5ce97`)
- **fuentes**: tipografía propia para los títulos del documento (`a0135fe`)
- **fuentes**: usar tipografías de Google Fonts, incrustadas en cada SVG (`7f5f9eb`)
- **impresion**: encabezado y pie de página configurables, con título, fecha y número de página (`1053c1c`)
- **editor**: opción para ajustar las líneas largas al ancho del editor de código (`1d03f41`)
- **visual**: editar los bloques PlantUML en una caja de texto con la línea del error marcada (`56ec15e`)
- **web**: reconocer los fences ```dibu en Markdown (`d8821d1`)
- **web**: dibujar los diagramas PlantUML con el motor TeaVM (`30b5993`)
- **esquema**: valores admitidos de sign en block_diagram (`52ff0c1`)
- **esquema**: valores admitidos de los campos anidados (`959cc61`)
- **web**: vista de documento e impresión en Markdown (`1c26387`)
- **web**: elegir el theme de dibu desde la barra (`cda7dfc`)
- **web**: actualizar los ejemplos de la página al catálogo de 70 tipos (`288a398`)
- **wasm**: incluir las familias comp y math del motor (`6933ee6`)
- **web**: agregar asistente de edición al editor de código (`f2cc214`)
- **web**: agregar editor visual de diagramas con formularios (`065e883`)
- **wasm**: exponer dibu_parse y los títulos de los bloques (`eaf14b3`)
- **web**: agregar editor con vista previa sincronizada (`c5fd7e0`)
- **wasm**: agregar crate puente que expone el motor dibu como WebAssembly (`8154150`)

### Corregido

- **fuentes**: tomar sólo los tramos latinos y griegos de las familias CJK y limitar cada familia a 1 MB (`d909ad5`)
- **impresion**: un diagrama no se parte entre páginas y se achica si es más alto que la hoja (`c100a22`)

### Documentación

- **readme**: revisión y límite de tamaño de las tipografías (`4dab73c`)
- **readme**: tipografía de los títulos (`7f1bd55`)
- ajuste de línea, encabezado y pie de impresión y tipografías de Google Fonts (`61af1b7`)
- explicar la edición visual de los bloques PlantUML (`dc7fe83`)
- **readme**: documentar los fences ```dibu (`5067531`)
- **readme**: dibu tiene 73 tipos (`1b2ce9c`)
- **readme**: dibu tiene 71 tipos (`36d1c7b`)
- documentar los themes en el editor (`0daba1f`)
- actualizar la cantidad de tipos soportados (`eff3c68`)
- documentar el asistente del editor de código (`95757e6`)
- documentar el editor visual y la extracción del esquema (`03068e9`)
- documentar funciones, compilación y estructura del proyecto (`a12e7d9`)

### Mantenimiento

- **navegador**: cubrir la revisión, el límite de tamaño y los tramos de las tipografías (`d1379b1`)
- **navegador**: cubrir la tipografía de los títulos (`4b185ea`)
- **navegador**: comprobar en el PDF que ningún diagrama se parte entre páginas (`d477c80`)
- **navegador**: cubrir la caja de texto PlantUML del editor visual (`d320a60`)
- **web**: cubrir los fences ```dibu (`af318c6`)
- **web**: cubrir la vista de documento y la de impresión (`a9c975f`)
- usar el crate dibu-wasm de dibu como motor (`7e55391`)
- cubrir los themes en el motor WASM y en el navegador (`162fbdc`)
- cubrir los ejemplos de comp y math en el smoke test y el round-trip (`1b37c5d`)
- cubrir el análisis de contexto y el asistente en el navegador (`2e52e6e`)
- **pages**: subir el artefacto de Pages en el job de construcción (`4b1fb4f`)
- clonar dibu sin token ahora que el repositorio es público (`d595b81`)
- compilar, probar y publicar el editor en GitHub Pages (`2c9efb4`)
- agregar prueba de extremo a extremo en Chrome headless (`5daa869`)
- verificar el round-trip del serializador YAML/JSON del editor visual (`23f6aaf`)
- extraer el esquema de campos de cada tipo para el editor visual (`4697b7f`)
- agregar smoke test del motor contra los fixtures de dibu (`3f8f996`)
- generar dist/index.html autocontenido con el motor WASM incrustado (`0c51717`)
- inicializar repositorio con licencia GPL-3.0 y .gitignore (`ffe4bc9`)
