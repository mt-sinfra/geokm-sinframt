# GeoKm SINFRA/MT v9 — Padrão corrigida

Baseada na v8(4) funcional. A separação em pastas usa scripts clássicos (não ES Modules), permitindo abrir o `index.html` diretamente no Windows/Firefox/Chrome sem servidor local.

- `config/` — campos e simbologia
- `css/` — estilos
- `js/` — lógica da aplicação
- `assets/` — recursos
- `templates/` — modelos

O Mapa Padrão é o fundo inicial. A conexão usa o FeatureServer `centralinfra_dbo_TBVGEOTRECHO/FeatureServer/0/query`.
