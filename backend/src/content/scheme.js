import sharp from 'sharp';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapText(text, maxChars = 28, maxLines = 2) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (!lines.length) return [];
  if (lines.length === maxLines) {
    const last = lines[maxLines - 1];
    if (last.length > maxChars) lines[maxLines - 1] = `${last.slice(0, maxChars - 1)}…`;
  }
  return lines;
}

export function buildSchemeSvg({ title = '', labels = [], width = 1024, height = 1536 } = {}) {
  const safeLabels = Array.isArray(labels) && labels.length ? labels : ['1', '2', '3', '4'];
  const points = [
    { x: width * 0.5, y: height * 0.34 },
    { x: width * 0.76, y: height * 0.5 },
    { x: width * 0.24, y: height * 0.5 },
    { x: width * 0.5, y: height * 0.68 },
  ];
  const edges = [
    [0, 1],
    [1, 2],
    [2, 1],
    [1, 3],
  ];
  const titleLines = wrapText(title, 32, 3);
  const titleSvg = titleLines
    .map(
      (line, index) =>
        `<text x="${width / 2}" y="${110 + index * 54}" text-anchor="middle" fill="#e2e8f0" font-family="DejaVu Sans, Arial, sans-serif" font-size="38" font-weight="700">${escapeXml(
          line
        )}</text>`
    )
    .join('');
  const nodeRadius = 92;
  const nodesSvg = points
    .map((point, index) => {
      const label = String(safeLabels[index] ?? index + 1);
      const lines = wrapText(label, 12, 2);
      const textY = point.y + (lines.length > 1 ? -8 : 10);
      const text = lines
        .map(
          (line, lineIndex) =>
            `<text x="${point.x}" y="${textY + lineIndex * 30}" text-anchor="middle" fill="#ffffff" font-family="DejaVu Sans, Arial, sans-serif" font-size="26" font-weight="600">${escapeXml(
              line
            )}</text>`
        )
        .join('');
      return `<g><circle cx="${point.x}" cy="${point.y}" r="${nodeRadius}" fill="#7c3aed" stroke="#22d3ee" stroke-width="6"/>${text}</g>`;
    })
    .join('');
  const arrowsSvg = edges
    .map(([from, to]) => {
      const a = points[from];
      const b = points[to];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.hypot(dx, dy) || 1;
      const startX = a.x + (dx / length) * (nodeRadius + 10);
      const startY = a.y + (dy / length) * (nodeRadius + 10);
      const endX = b.x - (dx / length) * (nodeRadius + 18);
      const endY = b.y - (dy / length) * (nodeRadius + 18);
      return `<line x1="${startX}" y1="${startY}" x2="${endX}" y2="${endY}" stroke="#22d3ee" stroke-width="5" marker-end="url(#arrow)"/>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1220"/>
      <stop offset="55%" stop-color="#111a2e"/>
      <stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>
    <marker id="arrow" markerWidth="12" markerHeight="12" refX="9" refY="6" orient="auto">
      <path d="M0,0 L12,6 L0,12 z" fill="#22d3ee"/>
    </marker>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <circle cx="${width - 120}" cy="140" r="220" fill="#7c3aed" opacity="0.16"/>
  <circle cx="120" cy="${height - 160}" r="260" fill="#22d3ee" opacity="0.10"/>
  ${titleSvg}
  ${arrowsSvg}
  ${nodesSvg}
</svg>`;
}

export async function renderSchemePng({ title = '', labels = [], width = 1024, height = 1536 } = {}) {
  const svg = buildSchemeSvg({ title, labels, width, height });
  return sharp(Buffer.from(svg)).png().toBuffer();
}
