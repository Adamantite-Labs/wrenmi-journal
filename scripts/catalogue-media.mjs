import { Buffer } from 'node:buffer';
import { crc32, deflateSync } from 'node:zlib';

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])), 8 + data.length);
  return out;
}

export function png(width, height, colourAt) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  const row = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colourAt(x, y);
      row[x * 3] = r;
      row[x * 3 + 1] = g;
      row[x * 3 + 2] = b;
    }
    const at = y * (stride + 1);
    raw[at] = 1;
    for (let i = 0; i < stride; i++) raw[at + 1 + i] = (row[i] - (i >= 3 ? row[i - 3] : 0)) & 0xff;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t))));

export function dusk(width = 1600, height = 1000) {
  const sun = { x: width * 0.68, y: height * 0.52, r: height * 0.09 };
  const ridge = (x, k, base, amp) => base + amp * Math.sin(x / (width / k)) + amp * 0.4 * Math.sin(x / (width / (k * 3.1)) + 1.3);
  return png(width, height, (x, y) => {
    const r1 = ridge(x, 2.2, height * 0.62, height * 0.05);
    const r2 = ridge(x + 400, 3.4, height * 0.72, height * 0.06);
    const r3 = ridge(x + 900, 5.1, height * 0.84, height * 0.05);
    if (y > r3) return mix([38, 32, 58], [20, 16, 30], (y - r3) / (height - r3));
    if (y > r2) return [64, 48, 86];
    if (y > r1) return [104, 72, 112];
    const d = Math.hypot(x - sun.x, y - sun.y);
    if (d < sun.r) return [255, 214, 140];
    const sky = mix([252, 176, 96], [86, 70, 150], y / (height * 0.62));
    return d < sun.r * 2.2 ? mix([255, 200, 130], sky, (d - sun.r) / (sun.r * 1.2)) : sky;
  });
}

export function lighthouse(width = 900, height = 1400) {
  const horizon = height * 0.58;
  return png(width, height, (x, y) => {
    const tower = Math.abs(x - width * 0.62) < width * 0.045 && y > height * 0.22 && y < height * 0.56;
    if (tower) return Math.floor((y - height * 0.22) / (height * 0.055)) % 2 === 0 ? [236, 236, 230] : [196, 60, 54];
    if (Math.abs(x - width * 0.62) < width * 0.065 && y > height * 0.19 && y <= height * 0.22) return [44, 44, 52];
    const land = horizon - height * 0.02 + Math.max(0, (width * 0.85 - x) * -0.2) + 30 * Math.sin(x / 70);
    if (y > land && x > width * 0.35) return mix([82, 104, 64], [52, 70, 42], (y - land) / (height - land));
    if (y > horizon) return mix([60, 120, 160], [20, 50, 80], (y - horizon) / (height - horizon));
    return mix([170, 205, 232], [236, 240, 244], y / horizon);
  });
}

export function tiles(size = 1200) {
  const palette = [[38, 92, 120], [232, 196, 104], [206, 98, 70], [240, 236, 226]];
  const cell = size / 12;
  return png(size, size, (x, y) => {
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const u = (x % cell) / cell - 0.5;
    const v = (y % cell) / cell - 0.5;
    if (Math.abs(u) > 0.46 || Math.abs(v) > 0.46) return [250, 248, 242];
    const pick = (cx * 7 + cy * 13 + ((cx * cy) % 5)) % 4;
    const inner = Math.hypot(u, v) < 0.28 ? palette[(pick + 2) % 4] : palette[pick];
    return inner;
  });
}

export function panorama(width = 3000, height = 700) {
  return png(width, height, (x, y) => {
    let peak = height * 0.45;
    for (const [k, a, p] of [[0.7, 0.18, 0], [1.9, 0.09, 2], [4.3, 0.05, 4]]) peak += height * a * Math.sin((x / width) * Math.PI * 2 * k + p);
    if (y > height * 0.82) return mix([92, 120, 70], [60, 86, 46], (y - height * 0.82) / (height * 0.18));
    if (y > peak) return y < peak + height * 0.05 && peak < height * 0.36 ? [244, 246, 250] : mix([110, 116, 136], [74, 80, 98], (y - peak) / height);
    return mix([120, 170, 220], [210, 228, 244], y / peak);
  });
}

export function tiny() {
  return png(120, 80, (x, y) => mix([40, 140, 110], [230, 240, 200], (x + y) / 200));
}

export function receipt(width = 700, height = 1200) {
  return png(width, height, (x, y) => {
    const margin = x < 60 || x > width - 60 || y < 70 || y > height - 70;
    if (margin) return [70, 66, 62];
    const line = Math.floor((y - 140) / 46);
    const inLine = (y - 140) % 46 < 14 && line >= 0 && line < 18;
    const length = 260 + ((line * 97) % 260);
    if (inLine && x > 110 && x < 110 + length) return [92, 92, 96];
    if (inLine && x > width - 220 && x < width - 110) return [92, 92, 96];
    if (y > height - 260 && y < height - 230 && x > 110 && x < width - 110) return [30, 30, 34];
    return [248, 246, 240];
  });
}

export function tune(seconds, root = 220) {
  const rate = 8000;
  const count = Math.round(seconds * rate);
  const steps = [0, 4, 7, 12, 7, 4, 2, 5, 9, 5, 0, -5];
  const data = Buffer.alloc(count);
  const note = rate * 0.5;
  for (let i = 0; i < count; i++) {
    const step = steps[Math.floor(i / note) % steps.length];
    const f = root * 2 ** (step / 12);
    const t = (i % note) / note;
    const envelope = Math.min(1, t * 12) * (1 - t) ** 1.5;
    const s = Math.sin((2 * Math.PI * f * i) / rate) * 0.7 + Math.sin((4 * Math.PI * f * i) / rate) * 0.2;
    data[i] = Math.round(128 + 100 * envelope * s);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + count, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(count, 40);
  return Buffer.concat([header, data]);
}

const pdfEscape = (text) => text.replace(/[\\()]/g, (c) => `\\${c}`);

export function pdf(title, pages) {
  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add('');
  const pagesId = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const kids = [];
  for (const page of pages) {
    const lines = [];
    let y = 760;
    lines.push(`BT /F2 20 Tf 72 ${y} Td (${pdfEscape(page.heading)}) Tj ET`);
    y -= 36;
    for (const paragraph of page.paragraphs) {
      const words = paragraph.split(' ');
      let line = '';
      for (const word of words) {
        if ((line + ' ' + word).length > 82) {
          lines.push(`BT /F1 11 Tf 72 ${y} Td (${pdfEscape(line.trim())}) Tj ET`);
          y -= 16;
          line = '';
        }
        line += ` ${word}`;
      }
      lines.push(`BT /F1 11 Tf 72 ${y} Td (${pdfEscape(line.trim())}) Tj ET`);
      y -= 28;
    }
    const content = lines.join('\n');
    const stream = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title (${pdfEscape(title)}) >>`);

  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const xml = (text) => text.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

export function xlsxMembers(rows) {
  const col = (i) => String.fromCharCode(65 + i);
  const cells = rows
    .map((row, r) => {
      const inner = row
        .map((value, c) => {
          const ref = `${col(c)}${r + 1}`;
          if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
          if (typeof value === 'string' && value.startsWith('=')) return `<c r="${ref}"><f>${xml(value.slice(1))}</f></c>`;
          return `<c r="${ref}" t="inlineStr"><is><t>${xml(String(value))}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${inner}</row>`;
    })
    .join('');
  const enc = (s) => Buffer.from(s, 'utf8');
  return [
    { path: '[Content_Types].xml', bytes: enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>') },
    { path: '_rels/.rels', bytes: enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
    { path: 'xl/workbook.xml', bytes: enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>') },
    { path: 'xl/_rels/workbook.xml.rels', bytes: enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>') },
    { path: 'xl/worksheets/sheet1.xml', bytes: enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${cells}</sheetData></worksheet>`) },
  ];
}
