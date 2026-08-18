const STATE = {
  rawFeatures: [],
  fieldNames: [],
  mapping: null,
  segments: [],
  byRodovia: new Map(),
  map: null,
  baseLayerGroup: null,
  resultLayerGroup: null,
  activeTileLayer: null,
  mode: 'coord',
  tileProviders: {},
  batchResults: [],
  lastActiveQueryData: null,
  selectedSegments: new Map(),
  coordDisplayFormat: 'dd'
};

function setLoading(active) {
  const bar = document.getElementById('loading-bar-container');
  if (active) bar.classList.add('active');
  else bar.classList.remove('active');
}

function parseCoordinate(val) {
  if (val === null || val === undefined) return NaN;
  if (typeof val === 'number') return val;
  let str = String(val).trim();
  if (str === '') return NaN;

  if (/[°º'"]/.test(str) || /[\d]+\s+[\d]+\s+[\d.]+/.test(str)) {
    const clean = str.replace(/[°º'"]/g, ' ').replace(/\s+/g, ' ').trim();
    const parts = clean.split(' ').map(Number);
    if (parts.length >= 1) {
      let deg = Math.abs(parts[0]);
      let min = parts.length > 1 ? parts[1] : 0;
      let sec = parts.length > 2 ? parts[2] : 0;
      let dec = deg + (min / 60) + (sec / 3600);
      if (str.startsWith('-') || str.toUpperCase().includes('S') || str.toUpperCase().includes('W')) {
        dec = -dec;
      }
      return dec;
    }
  }

  return parseFlexibleNumber(str);
}

function parseFlexibleNumber(str) {
  if (str === null || str === undefined) return NaN;
  str = String(str).trim();
  if (str === '') return NaN;
  if (str.includes(',') && str.includes('.')) str = str.replace(/\./g, '').replace(',', '.');
  else if (str.includes(',')) str = str.replace(',', '.');
  return parseFloat(str);
}

function fmtKm(v) { 
  return isNaN(v) ? '0,00' : v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); 
}

function fmtCoord(v) { return isNaN(v) ? '—' : v.toFixed(6); }

function toDMS(dec, isLat) {
  if (isNaN(dec)) return '—';
  const abs = Math.abs(dec);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = (minFloat - min) * 60;
  const hemi = isLat ? (dec >= 0 ? 'N' : 'S') : (dec >= 0 ? 'L' : 'O');
  return `${deg}°${String(min).padStart(2, '0')}'${sec.toFixed(2)}"${hemi}`;
}

function updateMouseCoordDisplay(lat, lon) {
  const el = document.getElementById('mouse-coord-text');
  if (!el) return;
  if (STATE.coordDisplayFormat === 'dms') {
    el.textContent = `${toDMS(lat, true)}   ${toDMS(lon, false)}`;
  } else {
    el.textContent = `${lat.toFixed(6)}°, ${lon.toFixed(6)}°`;
  }
}

function utmZoneFromLon(lon) { return Math.floor((lon + 180) / 6) + 1; }
function utmProj4String(zone) { return `+proj=utm +zone=${zone} +south +ellps=GRS80 +units=m +no_defs`; }
const GEO_PROJ4 = '+proj=longlat +ellps=GRS80 +no_defs';

function toUTM(lon, lat, utmDef) { return proj4(GEO_PROJ4, utmDef, [lon, lat]); }
function fromUTM(x, y, utmDef) { return proj4(utmDef, GEO_PROJ4, [x, y]); }
function distXY(a, b) { const dx = a[0] - b[0], dy = a[1] - b[1]; return Math.sqrt(dx*dx + dy*dy); }

function projectPointOnSegmentDetailed(p, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1];
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq === 0) return { point: a, t: 0, dist: distXY(p, a), side: 'Centro' };

  let t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / abLenSq;
  t = Math.max(0, Math.min(1, t));
  const proj = [a[0] + t * abx, a[1] + t * aby];
  
  const crossProduct = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const side = crossProduct > 0 ? 'Esquerda' : (crossProduct < 0 ? 'Direita' : 'Eixo');

  return { point: proj, t, dist: distXY(p, proj), side };
}

function buildProjectedPart(part) {
  const avgLon = part.reduce((s, v) => s + v[0], 0) / part.length;
  const zone = utmZoneFromLon(avgLon);
  const utmDef = utmProj4String(zone);
  const proj = part.map(([lon, lat]) => toUTM(lon, lat, utmDef));
  const cum = [0];
  for (let i = 1; i < proj.length; i++) cum.push(cum[i - 1] + distXY(proj[i - 1], proj[i]));
  return { wgs84: part, proj, cum, totalLength: cum[cum.length - 1], utmDef };
}

function nearestOnProjectedPart(lon, lat, ppart) {
  const p = toUTM(lon, lat, ppart.utmDef);
  let best = null;
  for (let i = 0; i < ppart.proj.length - 1; i++) {
    const r = projectPointOnSegmentDetailed(p, ppart.proj[i], ppart.proj[i + 1]);
    const along = ppart.cum[i] + r.t * (ppart.cum[i + 1] - ppart.cum[i]);
    if (best === null || r.dist < best.dist) {
      best = { dist: r.dist, along, point: r.point, side: r.side };
    }
  }
  if (best) {
    const ll = fromUTM(best.point[0], best.point[1], ppart.utmDef);
    best.lon = ll[0]; best.lat = ll[1];
  }
  return best;
}

function detectOrientation(ppart, latIni, lonIni) {
  if (isNaN(latIni) || lonIni === undefined || isNaN(lonIni)) return { forward: true, verified: false };
  const first = ppart.proj[0];
  const pIni = toUTM(lonIni, latIni, ppart.utmDef);
  return { forward: distXY(first, pIni) <= 50, verified: true };
}

function buildSegmentIndex() {
  const m = STATE.mapping;
  const segments = [];
  STATE.rawFeatures.forEach((f) => {
    const props = f.properties || {};
    const coords = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : (f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : []);
    
    coords.forEach((part) => {
      if (part.length < 2) return;
      const ppart = buildProjectedPart(part);
      const kmIni = parseFlexibleNumber(props[m.kmIni]);
      const kmFim = parseFlexibleNumber(props[m.kmFim]);
      const hasKm = !isNaN(kmIni) && !isNaN(kmFim);

      const latIni = m.latIni ? parseFlexibleNumber(props[m.latIni]) : NaN;
      const lonIni = m.lonIni ? parseFlexibleNumber(props[m.lonIni]) : NaN;
      const latFim = m.latFim ? parseFlexibleNumber(props[m.latFim]) : NaN;
      const lonFim = m.lonFim ? parseFlexibleNumber(props[m.lonFim]) : NaN;
      
      const orient = detectOrientation(ppart, latIni, lonIni);
      const rawPav = m.pavimento ? (props[m.pavimento] || '—') : '—';
      const rodoviaNome = String(props[m.rodovia] || '').trim();

      const coincidRaw = [
        m.coincidEst1 ? props[m.coincidEst1] : null,
        m.coincidEst2 ? props[m.coincidEst2] : null,
        m.coincidEst3 ? props[m.coincidEst3] : null,
        m.coincidFed ? props[m.coincidFed] : null
      ];
      const coincidentes = Array.from(new Set(
        coincidRaw
          .map(v => (v === null || v === undefined) ? '' : String(v).trim())
          .filter(v => v !== '' && v !== '-' && v.toUpperCase() !== rodoviaNome.toUpperCase())
      ));

      segments.push({
        idx: segments.length,
        rodovia: rodoviaNome,
        coincidentes,
        sre: String(props[m.sre] || '').trim(),
        kmIni: Math.min(kmIni, kmFim),
        kmFim: Math.max(kmIni, kmFim),
        hasKm,
        municipio: m.municipio ? (props[m.municipio] || '—') : '—',
        situacao: m.situacao ? (props[m.situacao] || '—') : '—',
        pavimento: rawPav,
        pavimentoNorm: normalizePavimento(rawPav),
        responsavel: m.responsavel ? (props[m.responsavel] || '—') : '—',
        latIni: isNaN(latIni) ? ppart.wgs84[0][1] : latIni,
        lonIni: isNaN(lonIni) ? ppart.wgs84[0][0] : lonIni,
        latFim: isNaN(latFim) ? ppart.wgs84[ppart.wgs84.length-1][1] : latFim,
        lonFim: isNaN(lonFim) ? ppart.wgs84[ppart.wgs84.length-1][0] : lonFim,
        ppart,
        orientationForward: orient.forward,
        props
      });
    });
  });

  STATE.segments = segments;
  STATE.byRodovia = new Map();
  segments.forEach(s => {
    const k = s.rodovia.toUpperCase();
    if (!STATE.byRodovia.has(k)) STATE.byRodovia.set(k, []);
    STATE.byRodovia.get(k).push(s);
  });
}

function queryByCoordinates(lat, lon, radiusM) {
  const candidates = [];
  for (const seg of STATE.segments) {
    const near = nearestOnProjectedPart(lon, lat, seg.ppart);
    if (!near || near.dist > radiusM) continue;

    let km = null, posRatio = null;
    if (seg.hasKm) {
      posRatio = seg.orientationForward ? (near.along / seg.ppart.totalLength) : (1 - near.along / seg.ppart.totalLength);
      posRatio = Math.max(0, Math.min(1, posRatio));
      km = seg.kmIni + posRatio * (seg.kmFim - seg.kmIni);
    }

    let adjustedSide = near.side;
    if (!seg.orientationForward && (adjustedSide === 'Esquerda' || adjustedSide === 'Direita')) {
      adjustedSide = adjustedSide === 'Esquerda' ? 'Direita' : 'Esquerda';
    }

    candidates.push({ seg, distance: near.dist, km, posRatio, lat: near.lat, lon: near.lon, side: adjustedSide });
  }
  return candidates.sort((a,b) => a.distance - b.distance);
}

document.addEventListener('DOMContentLoaded', () => {
  initMap();
  loadDataFromFeatureServer();

  const batchDropZone = document.getElementById('batch-drop-zone');
  const batchFileInput = document.getElementById('batch-file-input');
  batchDropZone.addEventListener('click', () => batchFileInput.click());
  batchFileInput.addEventListener('change', e => handleBatchFile(e.target.files[0]));

  document.getElementById('btn-download-template').addEventListener('click', downloadExcelTemplate);
  document.getElementById('btn-reload-data').addEventListener('click', loadDataFromFeatureServer);
  document.getElementById('btn-export-kml').addEventListener('click', exportResultsToKML);

  const rSlider = document.getElementById('radius-slider');
  rSlider.addEventListener('input', e => document.getElementById('radius-val').textContent = e.target.value);

  document.querySelectorAll('#query-mode-tabs .toggle-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#query-mode-tabs .toggle-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      STATE.mode = tab.dataset.mode;
      
      const modeCoordPanel = document.getElementById('mode-coord-panel');
      const modeKmPanel = document.getElementById('mode-km-panel');
      const modeBatchPanel = document.getElementById('mode-batch-panel');
      const step2NumBg = document.getElementById('step2-num-bg');
      const step2TitleText = document.getElementById('step2-title-text');
      const btnRunQuery = document.getElementById('btn-run-query');
      const radiusSlider = document.getElementById('radius-slider');

      modeCoordPanel.style.display = STATE.mode === 'coord' ? 'block' : 'none';
      modeKmPanel.style.display = STATE.mode === 'km' ? 'block' : 'none';
      modeBatchPanel.style.display = STATE.mode === 'batch' ? 'block' : 'none';

      let activeColor = '#2563EB';
      let titleName = 'Coordenada';
      if (STATE.mode === 'km') {
        activeColor = '#D97706';
        titleName = 'Rodovia / Km';
      } else if (STATE.mode === 'batch') {
        activeColor = '#059669';
        titleName = 'Lote (Excel/KML)';
      }

      step2NumBg.style.background = activeColor;
      step2TitleText.textContent = `Modo de Consulta: ${titleName}`;
      btnRunQuery.style.background = activeColor;
      radiusSlider.style.accentColor = activeColor;
      document.getElementById('radius-val').style.color = activeColor;
    });
  });

  document.getElementById('btn-run-query').addEventListener('click', executeQuery);
  document.getElementById('btn-clear-query').addEventListener('click', clearResults);

  document.querySelectorAll('.layer-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.layer-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const l = btn.dataset.layer;
      STATE.map.removeLayer(STATE.activeTileLayer);
      STATE.activeTileLayer = STATE.tileProviders[l].addTo(STATE.map);
    });
  });
});

function initMap() {
  STATE.map = L.map('map', { zoomControl: false }).setView([-15.4, -56.2], 7);
  L.control.zoom({ position: 'topleft' }).addTo(STATE.map);

  const HomeControl = L.Control.extend({
    options: { position: 'topleft' },
    onAdd: function () {
      const container = L.DomUtil.create('div', 'leaflet-bar leaflet-control leaflet-control-home');
      const link = L.DomUtil.create('a', '', container);
      link.href = '#';
      link.title = 'Voltar à visão inicial (limpar consulta)';
      link.innerHTML = '⌂';
      link.setAttribute('role', 'button');
      link.setAttribute('aria-label', 'Voltar à visão inicial');
      L.DomEvent.on(link, 'click', L.DomEvent.stop).on(link, 'click', resetMapView);
      return container;
    }
  });
  STATE.map.addControl(new HomeControl());

  STATE.tileProviders = {
    osm: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }),
    positron: L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', { maxZoom: 19 }),
    sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18 })
  };

  STATE.activeTileLayer = STATE.tileProviders.osm.addTo(STATE.map);
  STATE.baseLayerGroup = L.layerGroup().addTo(STATE.map);
  STATE.resultLayerGroup = L.layerGroup().addTo(STATE.map);

  STATE.map.on('mousemove', (e) => updateMouseCoordDisplay(e.latlng.lat, e.latlng.lng));
  STATE.map.on('mouseout', () => {
    const el = document.getElementById('mouse-coord-text');
    if (el) el.textContent = 'Mova o mouse sobre o mapa';
  });

  const coordDisplay = document.getElementById('mouse-coord-display');
  if (coordDisplay) {
    coordDisplay.addEventListener('click', () => {
      STATE.coordDisplayFormat = STATE.coordDisplayFormat === 'dd' ? 'dms' : 'dd';
      const center = STATE.map.getCenter();
      updateMouseCoordDisplay(center.lat, center.lng);
    });
  }
}

async function loadDataFromFeatureServer() {
  setLoading(true);
  const baseUrl = 'https://mapas.sinfra.mt.gov.br/server/rest/services/centralinfra_dbo_TBVGEOTRECHO/FeatureServer/0/query';
  let allFeatures = [];
  let offset = 0;
  const batchSize = 500;
  let hasMore = true;

  const box = document.getElementById('api-status-box');
  const btnReload = document.getElementById('btn-reload-data');
  btnReload.style.display = 'none';
  box.className = 'status-box show status-warn';

  try {
    while (hasMore) {
      box.textContent = `Carregando registros do banco Sinfra... (${allFeatures.length} trechos obtidos)`;
      const url = `${baseUrl}?where=1%3D1&outFields=*&f=geojson&resultOffset=${offset}&resultRecordCount=${batchSize}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error('Falha na conexão com o servidor da Sinfra-MT.');
      const geojson = await response.json();

      const features = geojson.features || [];
      if (features.length > 0) {
        allFeatures = allFeatures.concat(features);
        offset += batchSize;
        if (features.length < batchSize) hasMore = false;
      } else {
        hasMore = false;
      }
    }

    const lines = allFeatures.filter(f => f.geometry && (f.geometry.type === 'LineString' || f.geometry.type === 'MultiLineString'));
    if (lines.length === 0) throw new Error('Nenhuma feição de linha encontrada na API.');

    STATE.rawFeatures = lines;
    const cols = new Set();
    lines.slice(0, 100).forEach(f => Object.keys(f.properties || {}).forEach(k => cols.add(k)));
    STATE.fieldNames = Array.from(cols);

    autoMapFields();

    document.getElementById('step-load-status').style.display = 'none';
    document.getElementById('step-query').style.display = 'block';
    document.getElementById('map-hint-banner').style.display = 'flex';
  } catch (err) {
    box.className = 'status-box show status-err';
    box.textContent = 'Erro ao carregar dados: ' + err.message;
    btnReload.style.display = 'block';
  } finally {
    setLoading(false);
  }
}

function autoMapFields() {
  const mapping = {};
  const lowerCols = STATE.fieldNames.map(c => c.toLowerCase());
  
  FIELD_DEFS.forEach(fd => {
    let found = '';
    for (const g of fd.guesses) {
      const idx = lowerCols.findIndex(c => c.includes(g));
      if (idx >= 0) { found = STATE.fieldNames[idx]; break; }
    }
    mapping[fd.key] = found;
  });

  STATE.mapping = mapping;
  buildSegmentIndex();
  renderBaseLinesOnMap();
  populateRodoviaDropdown();
}

function downloadExcelTemplate() {
  const templateData = [
    { ID: "Ponto 01", Latitude: "-15.567890", Longitude: "-56.123456" },
    { ID: "Ponto 02 (GMS)", Latitude: "-15° 34' 05\"", Longitude: "-56° 07' 20\"" }
  ];
  const ws = XLSX.utils.json_to_sheet(templateData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Coordenadas");
  XLSX.writeFile(wb, "modelo_importacao_coordenadas.xlsx");
}

function handleBatchFile(file) {
  if (!file) return;
  const fileName = file.name.toLowerCase();
  if (fileName.endsWith('.kml')) {
    handleKMLImport(file);
  } else {
    handleBatchExcel(file);
  }
}

async function handleKMLImport(file) {
  setLoading(true);
  setStatus('query-status', 'warn', 'Lendo arquivo KML...');
  setTimeout(() => {
    try {
      const reader = new FileReader();
      reader.onload = (e) => {
        const text = e.target.result;
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(text, 'text/xml');
        const placemarks = xmlDoc.getElementsByTagName('Placemark');
        
        if (placemarks.length === 0) throw new Error('Nenhum elemento <Placemark> encontrado no KML.');

        const pointsList = [];
        for (let i = 0; i < placemarks.length; i++) {
          const pm = placemarks[i];
          const nameEl = pm.getElementsByTagName('name')[0];
          const id = nameEl ? nameEl.textContent.trim() : `Ponto ${i+1}`;
          
          const coordEl = pm.getElementsByTagName('coordinates')[0];
          if (coordEl) {
            const coordText = coordEl.textContent.trim();
            const firstCoordTriplet = coordText.split(/\s+/)[0];
            const parts = firstCoordTriplet.split(',');
            if (parts.length >= 2) {
              const lon = parseFlexibleNumber(parts[0]);
              const lat = parseFlexibleNumber(parts[1]);
              if (!isNaN(lat) && !isNaN(lon)) {
                pointsList.push({ id, lat, lon });
              }
            }
          }
        }

        if (pointsList.length === 0) throw new Error('Não foi possível extrair coordenadas válidas do KML.');

        STATE.batchResults = pointsList.map(item => {
          let matched = null;
          const res = queryByCoordinates(item.lat, item.lon, 50);
          if (res.length > 0) matched = res[0];
          return { id: item.id, lat: item.lat, lon: item.lon, matched };
        });

        renderBatchPreviewTable();
        setStatus('query-status', 'ok', `✓ KML importado: ${STATE.batchResults.length} ponto(s) processado(s).`);
        setLoading(false);
      };
      reader.readAsText(file);
    } catch (err) {
      setStatus('query-status', 'err', 'Erro ao ler KML: ' + err.message);
      setLoading(false);
    }
  }, 50);
}

async function handleBatchExcel(file) {
  setLoading(true);
  setTimeout(() => {
    try {
      const reader = new FileReader();
      reader.onload = (e) => {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(firstSheet);

        if (rows.length === 0) throw new Error('A planilha está vazia.');

        STATE.batchResults = rows.map((row, idx) => {
          const id = row.ID || row.id || `Ponto ${idx+1}`;
          const latRaw = row.Latitude || row.latitude || row.LAT;
          const lonRaw = row.Longitude || row.longitude || row.LON;
          const lat = parseCoordinate(latRaw);
          const lon = parseCoordinate(lonRaw);

          let matched = null;
          if (!isNaN(lat) && !isNaN(lon)) {
            const res = queryByCoordinates(lat, lon, 50);
            if (res.length > 0) matched = res[0];
          }
          return { id, lat, lon, matched };
        });

        renderBatchPreviewTable();
        setStatus('query-status', 'ok', `✓ ${STATE.batchResults.length} pontos lidos e processados.`);
        setLoading(false);
      };
      reader.readAsArrayBuffer(file);
    } catch (err) {
      setStatus('query-status', 'err', 'Erro ao ler Excel: ' + err.message);
      setLoading(false);
    }
  }, 50);
}

function renderBatchPreviewTable() {
  const container = document.getElementById('batch-preview-container');
  let html = `
    <div class="batch-table-wrap">
      <table class="batch-preview">
        <thead>
          <tr><th>ID</th><th>Km Encontrado</th><th>Rodovia</th></tr>
        </thead>
        <tbody>
  `;
  STATE.batchResults.forEach(item => {
    html += `<tr>
      <td><b>${item.id}</b></td>
      <td>${item.matched ? 'Km ' + fmtKm(item.matched.km) : 'Não localizado'}</td>
      <td>${item.matched ? item.matched.seg.rodovia : '—'}</td>
    </tr>`;
  });
  html += `</tbody></table></div>`;
  container.innerHTML = html;
}

function renderBaseLinesOnMap() {
  STATE.baseLayerGroup.clearLayers();
  STATE.segments.forEach(seg => {
    const latlngs = seg.ppart.wgs84.map(([lon, lat]) => [lat, lon]);
    const sym = getRoadSymbology(seg) || { color: '#64748B', weight: 2, dashArray: null };

    // Área invisível de toque/click, sem alterar a aparência da rodovia.
    const hitLine = L.polyline(latlngs, { color: '#000000', weight: Math.max(12, sym.weight + 8), opacity: 0, interactive: true });
    hitLine.on('click', (e) => { L.DomEvent.stopPropagation(e); selectSegmentDirectly(seg, e.latlng); });
    STATE.baseLayerGroup.addLayer(hitLine);

    const line = L.polyline(latlngs, {
      color: sym.color, weight: sym.weight, opacity: 0.95,
      dashArray: sym.dashArray || undefined,
      lineCap: sym.dashArray ? 'round' : 'butt', lineJoin: 'round', interactive: false
    });
    STATE.baseLayerGroup.addLayer(line);
  });
  if (STATE.segments.length > 0) {
    const visible = STATE.baseLayerGroup.getLayers().filter(l => l.options.opacity > 0);
    const allGroup = L.featureGroup(visible);
    STATE.map.fitBounds(allGroup.getBounds(), { padding: [30, 30] });
  }
}

function selectSegmentDirectly(seg, clickLatLng) {
  if (!clickLatLng) return;
  const near = nearestOnProjectedPart(clickLatLng.lng, clickLatLng.lat, seg.ppart);
  if (!near) return;

  let km = 0, posRatio = 0.5;
  if (seg.hasKm) {
    posRatio = seg.orientationForward ? (near.along / seg.ppart.totalLength) : (1 - near.along / seg.ppart.totalLength);
    posRatio = Math.max(0, Math.min(1, posRatio));
    km = seg.kmIni + posRatio * (seg.kmFim - seg.kmIni);
  }

  let adjustedSide = near.side;
  if (!seg.orientationForward && (adjustedSide === 'Esquerda' || adjustedSide === 'Direita')) {
    adjustedSide = adjustedSide === 'Esquerda' ? 'Direita' : 'Esquerda';
  }

  const best = {
    seg: seg,
    distance: near.dist,
    km: km,
    posRatio: posRatio,
    lat: near.lat,
    lon: near.lon,
    side: adjustedSide
  };

  // Clique no mapa: substitui a marcação SE for o mesmo trecho já selecionado
  // (permite reclicar em outro ponto do mesmo trecho e ver o Km atualizar),
  // mas preserva marcações de trechos distintos já selecionados anteriormente.
  renderSegmentSelection(seg, best, null);
  renderResultPanel(best);
  STATE.lastActiveQueryData = { type: 'single_point', results: [best], queryPoint: null };
}

function populateRodoviaDropdown() {
  const sel = document.getElementById('in-rodovia');
  sel.innerHTML = '<option value="ALL">🌐 Todas as Rodovias (Malha Completa)</option>';
  const list = Array.from(STATE.byRodovia.keys()).sort();
  list.forEach(r => {
    const opt = document.createElement('option');
    opt.value = r; opt.textContent = r;
    sel.appendChild(opt);
  });
}

function executeQuery() {
  setLoading(true);
  setStatus('query-status', 'warn', 'Calculando geolocalização e projeções...');
  clearMapSelections();

  setTimeout(() => {
    if (STATE.mode === 'coord') {
      const lat = parseCoordinate(document.getElementById('in-lat').value);
      const lon = parseCoordinate(document.getElementById('in-lon').value);
      const radius = parseFloat(document.getElementById('radius-slider').value);

      if (isNaN(lat) || isNaN(lon)) {
        setStatus('query-status', 'err', 'Informe coordenadas válidas.');
        setLoading(false);
        return;
      }

      const results = queryByCoordinates(lat, lon, radius);
      if (results.length === 0) {
        setStatus('query-status', 'err', `Nenhuma rodovia encontrada em um raio de ${radius}m.`);
        document.getElementById('step-results').style.display = 'none';
        setLoading(false);
        return;
      }
      displayResults(results, { lat, lon });
    } else if (STATE.mode === 'km') {
      const rod = document.getElementById('in-rodovia').value;
      const kmStr = document.getElementById('in-km').value.trim();
      const km = parseFlexibleNumber(kmStr);

      let matchedSegs = [];
      if (rod === 'ALL') {
        matchedSegs = STATE.segments;
      } else {
        matchedSegs = STATE.byRodovia.get(rod.toUpperCase()) || [];
      }

      if (kmStr !== '' && !isNaN(km)) {
        matchedSegs = matchedSegs.filter(s => s.hasKm && km >= s.kmIni - 0.001 && km <= s.kmFim + 0.001);
      }

      if (matchedSegs.length === 0) {
        setStatus('query-status', 'err', 'Nenhum trecho encontrado para os filtros informados.');
        document.getElementById('step-results').style.display = 'none';
        setLoading(false);
        return;
      }

      if (kmStr !== '' && !isNaN(km)) {
        const results = matchedSegs.map(seg => {
          const span = seg.kmFim - seg.kmIni;
          const ratio = span > 0 ? (km - seg.kmIni) / span : 0;
          const alongTarget = seg.orientationForward ? (ratio * seg.ppart.totalLength) : ((1 - ratio) * seg.ppart.totalLength);

          const cum = seg.ppart.cum, proj = seg.ppart.proj;
          let i = 0;
          while (i < cum.length - 1 && cum[i + 1] < alongTarget) i++;
          const segLen = cum[i + 1] - cum[i];
          const t = segLen > 0 ? (alongTarget - cum[i]) / segLen : 0;
          const x = proj[i][0] + t * (proj[i + 1][0] - proj[i][0]);
          const y = proj[i][1] + t * (proj[i + 1][1] - proj[i][1]);

          const ll = fromUTM(x, y, seg.ppart.utmDef);
          return { seg, km, lat: ll[1], lon: ll[0], distance: 0, posRatio: ratio, side: 'Eixo' };
        });
        displayResults(results, null);
      } else {
        displayRodoviaSegmentsFilter(matchedSegs, rod);
      }
    } else if (STATE.mode === 'batch') {
      if (STATE.batchResults.length === 0) {
        setStatus('query-status', 'err', 'Nenhuma planilha ou KML carregado.');
        setLoading(false);
        return;
      }
      displayBatchResultsOnMap();
    }

    setStatus('query-status', 'ok', '✓ Consulta concluída.');
    setLoading(false);
  }, 100);
}

function displayRodoviaSegmentsFilter(segments, rodName) {
  STATE.lastActiveQueryData = { type: 'rodovia_filter', segments, rodName };
  const container = document.getElementById('results-container');
  container.innerHTML = '';
  document.getElementById('step-results').style.display = 'block';

  const types = ['Pavimentada', 'Não Pavimentada', 'Planejada', 'Projetada'];
  const groups = {
    FEDERAL: { label: 'Rod. Federais', rows: Object.fromEntries(types.map(t => [t, { count: 0, ext: 0 }])) },
    ESTADUAL: { label: 'Rod. Estaduais', rows: Object.fromEntries(types.map(t => [t, { count: 0, ext: 0 }])) }
  };
  let totalExt = 0;
  let withoutOfficialSymbology = 0;
  const bounds = [];

  segments.forEach(seg => {
    const cls = getRoadClass(seg.responsavel);
    const norm = seg.pavimentoNorm;
    const segExt = Math.max(0, seg.kmFim - seg.kmIni);
    totalExt += segExt;
    if (groups[cls]?.rows[norm]) {
      groups[cls].rows[norm].count++;
      groups[cls].rows[norm].ext += segExt;
    } else {
      withoutOfficialSymbology++;
    }

    const latlngs = seg.ppart.wgs84.map(([lon, lat]) => [lat, lon]);
    bounds.push(...latlngs);
    const sym = getRoadSymbology(seg) || { color: '#64748B', weight: 2, dashArray: null };
    L.polyline(latlngs, {
      color: sym.color, weight: sym.weight, opacity: 1,
      dashArray: sym.dashArray || undefined,
      lineCap: sym.dashArray ? 'round' : 'butt'
    }).bindPopup(`<b>Rodovia: ${seg.rodovia}</b><br>SRE: ${seg.sre}<br>Km: ${fmtKm(seg.kmIni)} a ${fmtKm(seg.kmFim)}<br>Extensão: ${fmtKm(segExt)} km<br>Pavimento: ${seg.pavimento}<br>Município: ${seg.municipio}<br><a href="https://www.google.com/maps/search/?api=1&query=${seg.latIni},${seg.lonIni}" target="_blank">🗺️ Abrir no Google Maps</a>`).addTo(STATE.resultLayerGroup);
  });

  if (bounds.length > 0) STATE.map.fitBounds(L.latLngBounds(bounds), { padding: [50, 50] });

  const renderGroup = (groupKey) => {
    const group = groups[groupKey];
    let html = `<div class="legend-group-title">${group.label}</div><div class="legend-items">`;
    types.forEach(type => {
      const row = group.rows[type];
      const sym = getRoadSymbology({ responsavel: groupKey === 'FEDERAL' ? 'DNIT' : 'ESTADUAL', pavimentoNorm: type });
      if (!sym) return;
      const lineStyle = sym.dashArray
        ? `border-top: ${sym.weight}px ${sym.dashArray === '2,6' ? 'dotted' : 'dashed'} ${sym.color};`
        : `border-top: ${sym.weight}px solid ${sym.color};`;
      html += `<div class="legend-row"><div class="legend-label-wrap"><span class="legend-line-sample" style="${lineStyle}"></span><span>${type}</span></div><div class="legend-metrics"><span class="legend-badge-count">${row.count} trecho(s)</span><span class="legend-badge-ext">${fmtKm(row.ext)} km</span></div></div>`;
    });
    return html + '</div>';
  };

  container.innerHTML = `
    <div class="result-filter-title">Filtro: ${rodName === 'ALL' ? 'Todas as Rodovias' : 'Rodovia ' + rodName}</div>
    <div class="result-filter-subtitle">Exibindo ${segments.length} segmento(s) rodoviário(s).</div>
    <div class="pavement-legend-card">
      <div class="legend-title"><span>Legenda & Extensão da Malha</span><span class="legend-dynamic">DINÂMICO</span></div>
      ${renderGroup('FEDERAL')}
      <div class="legend-divider"></div>
      ${renderGroup('ESTADUAL')}
      ${withoutOfficialSymbology > 0 ? `<div class="legend-note">${withoutOfficialSymbology} trecho(s) sem simbologia oficial definida neste padrão.</div>` : ''}
      <div class="legend-total-bar"><span>Extensão Total Filtrada:</span><span class="legend-total-value">${fmtKm(totalExt)} km</span></div>
    </div>`;
}

function buildCoincidentNoteHTML(seg, compact) {
  if (!seg.coincidentes || seg.coincidentes.length === 0) return '';
  const lista = seg.coincidentes.join(', ');
  if (compact) {
    return `<div style="color:#FBBF24; font-weight:600;">🔀 <b>Coincide com:</b> ${lista}</div>`;
  }
  return `
    <div class="coincident-note">
      <div class="coincident-note-title">🔀 Rodovia coincidente neste trecho</div>
      <div>Este trecho físico é compartilhado com a(s) rota(s) <b>${lista}</b> (mesmo leito carroçável, mais de uma denominação cadastrada). O Km exibido aqui é relativo apenas à rodovia consultada — <b>${seg.rodovia}</b> — e pode divergir do quilômetro dessas outras rotas neste mesmo ponto.</div>
    </div>`;
}

function buildMarkerTooltipHTML(seg, best, segExt, gmapsUrl) {
  return `
    <div style="font-family: var(--font-sans); min-width: 220px;">
      <div style="font-size:12.5px; font-weight:800; color:#38BDF8; border-bottom:1px solid rgba(255,255,255,0.2); padding-bottom:8px; margin-bottom:10px;">
        🛣️ Rodovia: ${seg.rodovia}<br><br>
        🏢 SRE: ${seg.sre}
      </div>
      <div style="font-size:15px; font-weight:700; color:#FFFFFF; margin-bottom:10px;">
        📍 Km ${fmtKm(best.km)}
      </div>
      <div style="font-size:11px; color:#94A3B8; display:flex; flex-direction:column; gap:7px;">
        <div><b>Km Inicial / Fim:</b><br>${fmtKm(seg.kmIni)} → ${fmtKm(seg.kmFim)} (${fmtKm(segExt)} km)</div>
        <div><b>Município:</b><br>${seg.municipio}</div>
        <div><b>Situação:</b> ${seg.situacao}<br><b>Pavimento:</b> ${seg.pavimento}</div>
        <div><b>Responsável:</b><br>${seg.responsavel}</div>
        ${buildCoincidentNoteHTML(seg, true)}
        <div style="margin-top: 6px; padding-top: 8px; border-top: 1px solid rgba(255,255,255,0.15);"><a href="${gmapsUrl}" target="_blank" style="color: #38BDF8; font-weight: 700; text-decoration: underline; pointer-events: auto; cursor: pointer;">🗺️ Abrir no Google Maps</a></div>
      </div>
    </div>
  `;
}

function buildResultPanelHTML(best) {
  const pct = (best.posRatio * 100).toFixed(1);
  const divergenceMeters = best.distance ? best.distance.toFixed(1) : '0.0';
  const segExt = Math.max(0, best.seg.kmFim - best.seg.kmIni);
  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${best.lat},${best.lon}`;

  return `
    <div class="result-card-kpi">
      <div class="kpi-top">
        <div>
          <div class="kpi-road">${best.seg.rodovia}</div>
          <div style="font-size: 11px; color: #CBD5E1; margin-top: 2px;">SRE: ${best.seg.sre}</div>
        </div>
        <span class="kpi-sre">Divergência: ~${divergenceMeters}m</span>
      </div>
      <div class="kpi-km-value">Km ${fmtKm(best.km)}</div>
      <div class="kpi-km-label">Trecho Selecionado / Posição</div>

      <div class="segment-progress-wrap">
        <div class="segment-progress-labels">
          <span>Km ${fmtKm(best.seg.kmIni)}</span>
          <span>${pct}% do Trecho</span>
          <span>Km ${fmtKm(best.seg.kmFim)}</span>
        </div>
        <div class="segment-progress-bar">
          <div class="segment-progress-fill" style="width: ${pct}%;"></div>
          <div class="segment-progress-pin" style="left: ${pct}%;"></div>
        </div>
      </div>
    </div>

    <a href="${gmapsUrl}" target="_blank" class="btn btn-secondary" style="width: 100%; margin-bottom: 12px; font-size: 12px;">🗺️ Abrir no Google Maps Online</a>

    ${buildCoincidentNoteHTML(best.seg, false)}

    <details class="result-collapsible" open>
      <summary>🛣️ Dados do trecho</summary>
      <div class="key-value-list">
        <div class="kv-item"><div class="lbl">Rodovia / SRE</div><div class="val">${best.seg.rodovia} / ${best.seg.sre}</div></div>
        <div class="kv-item"><div class="lbl">Município</div><div class="val">${best.seg.municipio}</div></div>
        <div class="kv-item"><div class="lbl">Km Inicial</div><div class="val">Km ${fmtKm(best.seg.kmIni)}</div></div>
        <div class="kv-item"><div class="lbl">Km Final</div><div class="val">Km ${fmtKm(best.seg.kmFim)}</div></div>
        <div class="kv-item"><div class="lbl">Extensão do Trecho</div><div class="val">${fmtKm(segExt)} km</div></div>
        <div class="kv-item"><div class="lbl">Pavimento</div><div class="val">${best.seg.pavimento}</div></div>
        <div class="kv-item"><div class="lbl">Situação</div><div class="val">${best.seg.situacao}</div></div>
        <div class="kv-item"><div class="lbl">Responsável</div><div class="val">${best.seg.responsavel}</div></div>
        ${best.seg.coincidentes && best.seg.coincidentes.length > 0 ? `<div class="kv-item" style="grid-column: span 2;"><div class="lbl">Rodovia(s) Coincidente(s)</div><div class="val val-coincident">🔀 ${best.seg.coincidentes.join(', ')}</div></div>` : ''}
      </div>
    </details>
    <details class="result-collapsible">
      <summary>🌐 Coordenadas</summary>
      <div class="key-value-list">
        <div class="kv-item"><div class="lbl">Coordenada Início</div><div class="val">${fmtCoord(best.seg.latIni)}, ${fmtCoord(best.seg.lonIni)}</div></div>
        <div class="kv-item"><div class="lbl">Coordenada Fim</div><div class="val">${fmtCoord(best.seg.latFim)}, ${fmtCoord(best.seg.lonFim)}</div></div>
        <div class="kv-item" style="grid-column: span 2;"><div class="lbl">Coordenada Selecionada</div><div class="val">${fmtCoord(best.lat)}, ${fmtCoord(best.lon)}</div></div>
      </div>
    </details>
    <details class="result-collapsible">
      <summary>🎨 Simbologia</summary>
      <div class="symbology-info">
        ${(() => { const s = getRoadSymbology(best.seg); return s ? `<span class="legend-line-sample" style="border-top:${s.weight}px ${s.dashArray ? (s.dashArray==='2,6'?'dotted':'dashed') : 'solid'} ${s.color};"></span><span>${getRoadClass(best.seg.responsavel)} · ${best.seg.pavimentoNorm} · ${s.line}</span>` : '<span>Sem simbologia oficial definida para este registro.</span>'; })()}
      </div>
    </details>
  `;
}

function renderResultPanel(best) {
  const container = document.getElementById('results-container');
  document.getElementById('step-results').style.display = 'block';
  container.innerHTML = buildResultPanelHTML(best);
}

// Chave de agrupamento: uma mesma SRE pode ser formada por vários segmentos/partes
// internas (MultiLineString, trechos picotados por município etc). Agrupamos por
// SRE+Rodovia para que qualquer clique dentro da MESMA SRE substitua a marcação
// anterior, e não apenas cliques na exata mesma "parte" geométrica interna.
function segmentSelectionKey(seg) {
  return `${seg.rodovia}__${seg.sre}`;
}

// Desenha/atualiza no mapa a marcação de UMA SRE (linha destacada + pino + tooltip).
// Se a mesma SRE já estiver selecionada, substitui a marcação anterior
// (permite reclicar em outro ponto da mesma SRE e ver o Km atualizar).
// Se for uma SRE diferente, apenas adiciona ao lado das seleções já existentes.
function renderSegmentSelection(seg, best, queryPoint) {
  const key = segmentSelectionKey(seg);
  if (STATE.selectedSegments.has(key)) {
    const prev = STATE.selectedSegments.get(key);
    prev.layers.forEach(l => STATE.resultLayerGroup.removeLayer(l));
    STATE.selectedSegments.delete(key);
  }

  const layers = [];
  const latlngs = seg.ppart.wgs84.map(([lon, lat]) => [lat, lon]);
  const segExt = Math.max(0, seg.kmFim - seg.kmIni);
  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${best.lat},${best.lon}`;

  layers.push(L.polyline(latlngs, { color: '#38BDF8', weight: 8, opacity: 0.8 }).addTo(STATE.resultLayerGroup));
  layers.push(L.polyline(latlngs, { color: '#0284C7', weight: 4, opacity: 1.0 }).addTo(STATE.resultLayerGroup));

  const pinIcon = L.divIcon({ className: 'pin-marker-icon', iconSize: [24, 24], iconAnchor: [12, 24] });
  const marker = L.marker([best.lat, best.lon], { icon: pinIcon, interactive: false }).addTo(STATE.resultLayerGroup);
  marker.bindTooltip(buildMarkerTooltipHTML(seg, best, segExt, gmapsUrl), {
    permanent: true, direction: 'right', className: 'leaflet-tooltip-km', offset: [45, 0], interactive: true
  }).openTooltip();
  layers.push(marker);

  if (queryPoint) {
    const pulseIcon = L.divIcon({ className: 'pulse-marker', iconSize: [16, 16], iconAnchor: [8, 8] });
    layers.push(L.marker([queryPoint.lat, queryPoint.lon], { icon: pulseIcon, interactive: false }).addTo(STATE.resultLayerGroup));
    layers.push(L.polyline([[queryPoint.lat, queryPoint.lon], [best.lat, best.lon]], { color: '#38BDF8', weight: 2, dashArray: '4,4' }).addTo(STATE.resultLayerGroup));
  }

  STATE.selectedSegments.set(key, { layers, best });
}

// Limpa TODAS as seleções e camadas de resultado (usado por "Limpar", pelo botão Home
// e ao iniciar uma nova consulta pelo formulário — comportamento exclusivo/substitutivo).
function clearMapSelections() {
  STATE.selectedSegments.clear();
  STATE.resultLayerGroup.clearLayers();
}

function displayResults(results, queryPoint) {
  const best = results[0];
  clearMapSelections();
  renderSegmentSelection(best.seg, best, queryPoint);
  renderResultPanel(best);
  STATE.lastActiveQueryData = { type: 'single_point', results, queryPoint };

  if (queryPoint) {
    STATE.map.fitBounds(L.latLngBounds([[queryPoint.lat, queryPoint.lon], [best.lat, best.lon]]), { padding: [100, 100] });
  } else {
    STATE.map.setView([best.lat, best.lon], 14);
  }
}

function displayBatchResultsOnMap() {
  STATE.lastActiveQueryData = { type: 'batch_results', results: STATE.batchResults };
  const bounds = [];
  STATE.batchResults.forEach(item => {
    if (!item.matched) return;
    const m = item.matched;
    bounds.push([m.lat, m.lon]);
    const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${m.lat},${m.lon}`;
    
    const pinIcon = L.divIcon({ className: 'pin-marker-icon', iconSize: [20, 20], iconAnchor: [10, 20] });
    L.marker([m.lat, m.lon], { icon: pinIcon })
      .bindPopup(`<b>ID: ${item.id}</b><br>Rodovia: ${m.seg.rodovia}<br>SRE: ${m.seg.sre}<br>Km: ${fmtKm(m.km)}<br>Divergência: ~${m.distance.toFixed(1)}m<br><a href="${gmapsUrl}" target="_blank">🗺️ Abrir no Google Maps</a>`)
      .addTo(STATE.resultLayerGroup);
  });

  if (bounds.length > 0) {
    STATE.map.fitBounds(L.latLngBounds(bounds), { padding: [50, 50] });
  }
  document.getElementById('step-results').style.display = 'none';
}

function exportResultsToKML() {
  if (!STATE.lastActiveQueryData) {
    alert('Nenhum resultado ativo para exportar.');
    return;
  }

  let kmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>GeoKm SINFRA-MT - Exportacao</name>
`;

  const data = STATE.lastActiveQueryData;
  if (data.type === 'single_point') {
    const best = data.results[0];
    kmlContent += `
    <Placemark>
      <name>${best.seg.rodovia} - Km ${fmtKm(best.km)}</name>
      <description><![CDATA[Rodovia: ${best.seg.rodovia}<br/>SRE: ${best.seg.sre}<br/>Km: ${fmtKm(best.km)}<br/>Município: ${best.seg.municipio}<br/>Pavimento: ${best.seg.pavimento}]]></description>
      <Point>
        <coordinates>${best.lon},${best.lat},0</coordinates>
      </Point>
    </Placemark>`;
  } else if (data.type === 'rodovia_filter') {
    data.segments.forEach((seg, idx) => {
      const coordsStr = seg.ppart.wgs84.map(pt => `${pt[0]},${pt[1]},0`).join(' ');
      kmlContent += `
    <Placemark>
      <name>${seg.rodovia} (${seg.sre})</name>
      <description><![CDATA[Rodovia: ${seg.rodovia}<br/>SRE: ${seg.sre}<br/>Km Ini: ${fmtKm(seg.kmIni)}<br/>Km Fim: ${fmtKm(seg.kmFim)}<br/>Pavimento: ${seg.pavimento}<br/>Município: ${seg.municipio}]]></description>
      <LineString>
        <coordinates>${coordsStr}</coordinates>
      </LineString>
    </Placemark>`;
    });
  } else if (data.type === 'batch_results') {
    data.results.forEach(item => {
      if (!item.matched) return;
      const m = item.matched;
      kmlContent += `
    <Placemark>
      <name>${item.id} - ${m.seg.rodovia} Km ${fmtKm(m.km)}</name>
      <description><![CDATA[ID: ${item.id}<br/>Rodovia: ${m.seg.rodovia}<br/>SRE: ${m.seg.sre}<br/>Km: ${fmtKm(m.km)}]]></description>
      <Point>
        <coordinates>${m.lon},${m.lat},0</coordinates>
      </Point>
    </Placemark>`;
    });
  }

  kmlContent += `
  </Document>
</kml>`;

  const blob = new Blob([kmlContent], { type: 'application/vnd.google-earth.kml+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'geokm_sinfra_exportacao.kml';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function clearFormAndResults() {
  document.getElementById('in-lat').value = '';
  document.getElementById('in-lon').value = '';
  document.getElementById('in-km').value = '';
  const rodSelect = document.getElementById('in-rodovia');
  if (rodSelect) rodSelect.selectedIndex = 0;

  STATE.batchResults = [];
  STATE.lastActiveQueryData = null;
  const batchPreview = document.getElementById('batch-preview-container');
  if (batchPreview) batchPreview.innerHTML = '';

  clearMapSelections();
  document.getElementById('step-results').style.display = 'none';
}

function clearResults() {
  clearFormAndResults();
  setStatus('query-status', 'ok', 'Memória limpa com sucesso. Aguardando novo clique ou consulta.');
}

// Botão "Home" do mapa: limpa a consulta atual e reenquadra a malha completa,
// como se a página tivesse acabado de carregar.
function resetMapView() {
  clearFormAndResults();
  setStatus('query-status', 'ok', 'Visão reiniciada. Aguardando novo clique ou consulta.');

  if (STATE.segments.length > 0) {
    const visible = STATE.baseLayerGroup.getLayers().filter(l => l.options.opacity > 0);
    const allGroup = L.featureGroup(visible);
    STATE.map.fitBounds(allGroup.getBounds(), { padding: [30, 30] });
  } else {
    STATE.map.setView([-15.4, -56.2], 7);
  }
}

function setStatus(id, type, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = `status-box show status-${type}`;
  el.textContent = msg;
}