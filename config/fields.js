// Campos utilizados pela aplicação GeoKm SINFRA/MT
const FIELD_DEFS = [
  { key: 'sre', required: true, guesses: ['sre', 'trecho', 'segmento'] },
  { key: 'rodovia', required: true, guesses: ['rodovia', 'rod', 'br', 'mt_mapa', 'via'] },
  { key: 'kmIni', required: true, guesses: ['km_inicial', 'ext_inicia', 'km_inic', 'kminicial', 'km_ini'] },
  { key: 'kmFim', required: true, guesses: ['km_final', 'ext_final', 'km_fim', 'kmfinal'] },
  { key: 'municipio', required: false, guesses: ['nmmunicipi', 'municipio', 'cidade'] },
  { key: 'situacao', required: false, guesses: ['tipo_situacao', 'tipo_situa', 'situacao'] },
  { key: 'pavimento', required: false, guesses: ['tipo_pavimento', 'tipo_pavim', 'pavimento', 'cobertura'] },
  { key: 'responsavel', required: false, guesses: ['responsavel', 'resp', 'orgao', 'jurisdica'] },
  { key: 'latIni', required: false, guesses: ['latitude_ini', 'latitude_i', 'lat_inicio', 'lat_ini'] },
  { key: 'lonIni', required: false, guesses: ['longitude_ini', 'longitude_', 'long_inici', 'lon_ini'] },
  { key: 'latFim', required: false, guesses: ['latitude_fim', 'latitude_f', 'lat_fim'] },
  { key: 'lonFim', required: false, guesses: ['longitude_fim', 'longitude_f', 'lon_fim'] },
  { key: 'coincidEst1', required: false, guesses: ['sgcoincidestadual1'] },
  { key: 'coincidEst2', required: false, guesses: ['sgcoincidestadual2'] },
  { key: 'coincidEst3', required: false, guesses: ['sgcoincidestadual3'] },
  { key: 'coincidFed', required: false, guesses: ['sgcoincidentfederal'] }
];
