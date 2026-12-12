import type { NormalizedLine } from '../../shared/types.js';

function pdfEscape(text: string): string {
  // Replace non-ASCII characters with safe ASCII fallback for Helvetica Type1 PDF streams
  const ascii = text.replace(/[^\x20-\x7E]/g, '?');
  return ascii.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function fmtQuota(line: NormalizedLine): string {
  const m = line.mainQuota;
  if (!m) return 'No quota data';
  return `${m.remaining.toFixed(1)} / ${m.total.toFixed(1)} ${m.unit.toUpperCase()} (${Math.round(m.remainingPct)}%)`;
}

function fmtBalance(line: NormalizedLine): string {
  return line.balanceEgp !== null ? `${line.balanceEgp.toFixed(2)} EGP` : '-';
}

function fmtDate(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '-' : d.toISOString().slice(0, 10);
}

/**
 * Generates a valid, clean PDF 1.4 summary report of all active telecom lines
 * with zero external binaries or Chromium dependencies.
 */
export function generateTelecomPdfReport(
  serverName: string,
  lines: NormalizedLine[],
  period: string,
): Buffer {
  const active = lines.filter((l) => !l.archived);
  const generatedAt = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

  const ops: string[] = [];
  const drawText = (x: number, y: number, size: number, bold: boolean, text: string) => {
    ops.push(`BT ${bold ? '/F2' : '/F1'} ${size} Tf ${x} ${y} Td (${pdfEscape(text)}) Tj ET`);
  };
  const drawLine = (x1: number, y1: number, x2: number, y2: number) => {
    ops.push(`0.75 w 0.8 0.82 0.86 RG ${x1} ${y1} m ${x2} ${y2} l S`);
  };

  let y = 752;
  drawText(42, y, 18, true, 'Klue Telecom Portal - Usage Report');
  y -= 18;
  drawText(
    42,
    y,
    9.5,
    false,
    `Source: ${serverName}   |   Period: ${period.toUpperCase()}   |   Generated: ${generatedAt}`,
  );
  y -= 12;
  drawLine(42, y, 570, y);
  y -= 20;

  const lowCount = active.filter((l) => l.isLowQuota).length;
  drawText(
    42,
    y,
    10.5,
    true,
    `Active Lines: ${active.length}     Low-Quota Alerts: ${lowCount}`,
  );
  y -= 24;

  // Table header
  drawText(42, y, 9, true, 'CARRIER');
  drawText(104, y, 9, true, 'LINE / NUMBER');
  drawText(240, y, 9, true, 'MAIN QUOTA');
  drawText(405, y, 9, true, 'BALANCE');
  drawText(490, y, 9, true, 'RENEWS');
  y -= 6;
  drawLine(42, y, 570, y);
  y -= 16;

  if (active.length === 0) {
    drawText(42, y, 10, false, 'No active telecom lines configured yet.');
  } else {
    for (const line of active.slice(0, 26)) {
      const label = `${line.displayName} (${line.number})`.slice(0, 26);
      drawText(42, y, 9, true, `${line.carrier.toUpperCase()} ${line.lineType}`);
      drawText(104, y, 9, false, label);
      drawText(240, y, 9, false, fmtQuota(line).slice(0, 28));
      drawText(405, y, 9, false, fmtBalance(line));
      drawText(490, y, 9, false, fmtDate(line.renewsAt));
      y -= 14;
      if (line.packageName || line.isLowQuota) {
        const sub = [
          line.packageName ? `Plan: ${line.packageName}` : '',
          line.isLowQuota ? '[LOW QUOTA]' : '',
          line.lastError ? `[ERROR: ${line.lastError.type}]` : '',
        ]
          .filter(Boolean)
          .join('  ');
        drawText(104, y, 8, false, sub.slice(0, 72));
        y -= 13;
      }
      drawLine(42, y + 6, 570, y + 6);
      y -= 4;
      if (y < 60) break;
    }
  }

  drawText(42, 34, 8, false, 'Generated locally by Klue Telecom Portal (Node.js Native Engine)');

  const contentStream = ops.join('\n');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(contentStream, 'utf8')} >> stream\n${contentStream}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    '6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}
