// Padrão cartográfico oficial utilizado no portal de referência.
const ROAD_SYMBOLOGY = {
  FEDERAL: {
    'Pavimentada': { color: '#cf2b2e', weight: 3, dashArray: null, line: 'contínua' },
    'Não Pavimentada': { color: '#993436', weight: 3, dashArray: null, line: 'contínua' },
    'Planejada': { color: '#cf2b2e', weight: 3, dashArray: '2,6', line: 'pontilhada' }
  },
  ESTADUAL: {
    'Pavimentada': { color: '#37a600', weight: 2, dashArray: null, line: 'contínua' },
    'Não Pavimentada': { color: '#215209', weight: 2, dashArray: null, line: 'contínua' },
    'Planejada': { color: '#1b4a01', weight: 3, dashArray: '10,6', line: 'tracejada' },
    'Projetada': { color: '#1b4a01', weight: 3, dashArray: '2,6', line: 'pontilhada' }
  }
};

function normalizePavimento(val) {
  if (!val || val === '—') return 'Outros';
  const v = String(val).trim().toLowerCase();
  if (v.includes('pavimentada') && !v.includes('nao') && !v.includes('não')) return 'Pavimentada';
  if (v.includes('nao pavimentada') || v.includes('não pavimentada') || v.includes('terra') || v.includes('leito natural')) return 'Não Pavimentada';
  if (v.includes('planejada')) return 'Planejada';
  if (v.includes('projetada')) return 'Projetada';
  if (v.includes('balsa')) return 'Balsa';
  return String(val).trim();
}

function getRoadClass(responsavel) {
  return String(responsavel || '').trim().toUpperCase() === 'DNIT' ? 'FEDERAL' : 'ESTADUAL';
}

function getRoadSymbology(seg) {
  return ROAD_SYMBOLOGY[getRoadClass(seg.responsavel)]?.[seg.pavimentoNorm] || null;
}
