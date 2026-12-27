import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';

function findFont(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return '';
}

function resolveFonts() {
  const envoronment = process.env.AD_GUIDE_FONT_PATH;
  const body = findFont([
    envoronment,
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans.ttf',
    'C:/Windows/Fonts/arial.ttf',
  ]);
  const bold = findFont([
    process.env.AD_GUIDE_BOLD_FONT_PATH,
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
    'C:/Windows/Fonts/arialbd.ttf',
  ]);
  return { body, bold: bold || body };
}

export function renderAdGuidePdf(markdown) {
  return new Promise((resolve, reject) => {
    const fonts = resolveFonts();
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 48, bottom: 48, left: 48, right: 48 },
      info: {
        Title: 'Рекламная студия: инструкция и требования РФ',
        Author: 'Рекламная студия MAX',
      },
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    if (fonts.body) {
      doc.registerFont('body', fonts.body);
      doc.registerFont('bold', fonts.bold);
    }
    const bodyFont = fonts.body ? 'body' : 'Helvetica';
    const boldFont = fonts.bold ? 'bold' : 'Helvetica-Bold';
    const lines = String(markdown || '').split(/\r?\n/);
    let inCode = false;
    for (const rawLine of lines) {
      const line = rawLine.replace(/\s+$/u, '');
      const trimmed = line.trim();
      if (trimmed === '~~~') {
        inCode = !inCode;
        doc.moveDown(0.25);
        continue;
      }
      if (!trimmed) {
        doc.moveDown(0.35);
        continue;
      }
      if (inCode) {
        doc.moveDown(0.1);
        doc.font(bodyFont).fontSize(9).fillColor('#333333').text(line, { indent: 12 });
        continue;
      }
      if (trimmed.startsWith('### ')) {
        doc.moveDown(0.3);
        doc.font(boldFont).fontSize(12).fillColor('#111111').text(trimmed.slice(4));
        doc.moveDown(0.15);
      } else if (trimmed.startsWith('## ')) {
        doc.moveDown(0.35);
        doc.font(boldFont).fontSize(14).fillColor('#111111').text(trimmed.slice(3));
        doc.moveDown(0.15);
      } else if (trimmed.startsWith('# ')) {
        doc.font(boldFont).fontSize(20).fillColor('#111111').text(trimmed.slice(2));
        doc.moveDown(0.5);
      } else if (/^[-*] /u.test(trimmed)) {
        doc.font(bodyFont).fontSize(10).fillColor('#222222').text(`• ${trimmed.slice(2)}`, { indent: 10 });
      } else if (/^\d+\.\s/u.test(trimmed)) {
        doc.font(bodyFont).fontSize(10).fillColor('#222222').text(trimmed, { indent: 10 });
      } else {
        doc.font(bodyFont).fontSize(10).fillColor('#222222').text(trimmed);
      }
    }
    doc.end();
  });
}

export function adGuidePdfFilename() {
  return path.basename('ad-studio-guide.pdf');
}
