import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { Carrier, NormalizedLine } from '../../shared/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CARRIER_HEX: Record<Carrier, string> = {
  we: '#6D28D9',
  vodafone: '#E60000',
  orange: '#FF7900',
  etisalat: '#16A34A',
};

function findFont(fileName: string): string | null {
  const candidates = [
    path.resolve(__dirname, '../../../../crates/klue-app/assets/fonts', fileName),
    path.resolve(__dirname, '../../../../../crates/klue-app/assets/fonts', fileName),
    path.resolve(process.cwd(), '../crates/klue-app/assets/fonts', fileName),
    path.resolve(process.cwd(), 'crates/klue-app/assets/fonts', fileName),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toISOString().slice(0, 10);
}

/**
 * Generates a rich graphical PDF report with PDFKit:
 * - Full Arabic font support (Google Sans Arabic TTF) + DM Sans Latin
 * - KPI summary strip
 * - Per-line cards with carrier color badges, vector quota progress bars,
 *   bundle breakdowns, balance/renewal details, and embedded daily usage bar charts.
 */
export async function generateTelecomPdfReport(
  serverName: string,
  lines: NormalizedLine[],
  period: string,
  lang: 'en' | 'ar' = 'en',
): Promise<Buffer> {
  const active = lines.filter((l) => !l.archived);
  const generatedAt = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const isAr = lang === 'ar';

  const doc = new PDFDocument({
    size: 'A4',
    margin: 40,
    compress: false,
    info: {
      Title: isAr ? 'تقرير استهلاك الاتصالات - Klue' : 'Klue Telecom Portal - Usage Report',
      Author: serverName,
    },
  });

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  // Register embedded TTF fonts (Arabic + Latin) when available
  const arReg = findFont('google-sans-arabic-400.ttf');
  const arBold = findFont('google-sans-arabic-700.ttf');
  const enReg = findFont('dm-sans-latin-400.ttf');
  const enBold = findFont('dm-sans-latin-600.ttf');

  const regularFont = isAr && arReg ? 'ArRegular' : enReg ? 'EnRegular' : 'Helvetica';
  const boldFont = isAr && arBold ? 'ArBold' : enBold ? 'EnBold' : 'Helvetica-Bold';
  const hasArabicFont = Boolean(arReg && arBold);

  if (arReg) doc.registerFont('ArRegular', arReg);
  if (arBold) doc.registerFont('ArBold', arBold);
  if (enReg) doc.registerFont('EnRegular', enReg);
  if (enBold) doc.registerFont('EnBold', enBold);

  const pickFont = (text: string, bold: boolean): string => {
    const hasArabicChars = /[\u0600-\u06FF]/.test(text);
    if (hasArabicChars && hasArabicFont) return bold ? 'ArBold' : 'ArRegular';
    return bold ? boldFont : regularFont;
  };

  const pageWidth = doc.page.width - 80; // 515pt

  // ── Header Banner ──────────────────────────────────────────────────────────
  doc
    .roundedRect(40, 36, pageWidth, 66, 10)
    .fill('#0C3A40');

  doc
    .fillColor('#B2F24C')
    .font(boldFont)
    .fontSize(9)
    .text('KLUE TELECOM PORTAL', 56, 48, { width: pageWidth - 32 });

  const titleText = isAr ? 'تقرير استهلاك خطوط الاتصالات' : 'Telecom Usage & Quota Report';
  doc
    .fillColor('#FFFFFF')
    .font(pickFont(titleText, true))
    .fontSize(17)
    .text(titleText, 56, 61, {
      width: pageWidth - 32,
      align: isAr ? 'right' : 'left',
      features: isAr ? ['rtla'] : undefined,
    });

  doc
    .fillColor('#C1DFDC')
    .font(regularFont)
    .fontSize(8.5)
    .text(
      `${serverName}  •  Period: ${period.toUpperCase()}  •  ${generatedAt}`,
      56,
      85,
      { width: pageWidth - 32 },
    );

  // ── KPI Summary Row ────────────────────────────────────────────────────────
  const lowCount = active.filter((l) => l.isLowQuota).length;
  const totalBalance = active.reduce((sum, l) => sum + (l.balanceEgp ?? 0), 0);
  const kpiY = 114;
  const kpiW = (pageWidth - 20) / 3;

  const kpis = [
    {
      label: isAr ? 'الخطوط النشطة' : 'ACTIVE LINES',
      value: String(active.length),
      accent: '#0F8A79',
    },
    {
      label: isAr ? 'تنبيهات انخفاض الباقة' : 'LOW-QUOTA ALERTS',
      value: String(lowCount),
      accent: lowCount > 0 ? '#DC2626' : '#0F8A79',
    },
    {
      label: isAr ? 'إجمالي الرصيد' : 'COMBINED BALANCE',
      value: `${totalBalance.toFixed(2)} EGP`,
      accent: '#714B67',
    },
  ];

  kpis.forEach((k, idx) => {
    const x = 40 + idx * (kpiW + 10);
    doc.roundedRect(x, kpiY, kpiW, 46, 8).fillAndStroke('#F8FAFC', '#E2E8F0');
    doc
      .fillColor('#64748B')
      .font(pickFont(k.label, true))
      .fontSize(8)
      .text(k.label, x + 12, kpiY + 9, { width: kpiW - 24 });
    doc
      .fillColor(k.accent)
      .font(boldFont)
      .fontSize(14)
      .text(k.value, x + 12, kpiY + 23, { width: kpiW - 24 });
  });

  // ── Per-Line Graphical Cards ───────────────────────────────────────────────
  let y = 176;

  if (active.length === 0) {
    doc
      .fillColor('#64748B')
      .font(regularFont)
      .fontSize(11)
      .text(
        isAr ? 'لا توجد خطوط اتصالات نشطة حالياً.' : 'No active telecom lines configured yet.',
        40,
        y,
      );
  } else {
    for (const line of active) {
      const hist = line.mainQuota ? line.usageHistory[line.mainQuota.key] : undefined;
      const chartPoints = hist?.daily.slice(-14) ?? [];
      const hasChart = chartPoints.length >= 2;
      const cardH = hasChart ? 156 : 100;

      if (y + cardH > doc.page.height - 52) {
        doc.addPage();
        y = 44;
      }

      const carrierColor = CARRIER_HEX[line.carrier] ?? '#0F8A79';
      const barColor = line.isLowQuota ? '#DC2626' : carrierColor;

      // Card container
      doc
        .roundedRect(40, y, pageWidth, cardH, 9)
        .fillAndStroke('#FFFFFF', line.isLowQuota ? '#FCA5A5' : '#E2E8F0');

      // Carrier badge pill
      doc.roundedRect(52, y + 12, 46, 18, 4).fill(carrierColor);
      doc
        .fillColor('#FFFFFF')
        .font(boldFont)
        .fontSize(8.5)
        .text(line.carrier.toUpperCase(), 52, y + 16, { width: 46, align: 'center' });

      // Line display name + pretty number
      const titleLine = `${line.displayName} (${line.prettyNumber})`;
      doc
        .fillColor('#0F172A')
        .font(pickFont(titleLine, true))
        .fontSize(11.5)
        .text(titleLine, 108, y + 11, { width: 270 });

      // Package + renewal date
      const pkgText =
        (isAr && line.packageNameAr ? line.packageNameAr : line.packageName) ||
        line.lineType.toUpperCase();
      doc
        .fillColor('#64748B')
        .font(pickFont(pkgText, false))
        .fontSize(8.5)
        .text(`${pkgText}  •  Renews: ${fmtDate(line.renewsAt)}`, 108, y + 26, { width: 270 });

      // Balance on right
      const balStr = line.balanceEgp !== null ? `${line.balanceEgp.toFixed(2)} EGP` : '—';
      doc
        .fillColor('#0F172A')
        .font(boldFont)
        .fontSize(11)
        .text(balStr, 390, y + 12, { width: 152, align: 'right' });
      doc
        .fillColor('#64748B')
        .font(regularFont)
        .fontSize(8)
        .text(isAr ? 'الرصيد' : 'Balance', 390, y + 26, { width: 152, align: 'right' });

      // Main quota text & vector progress bar
      const q = line.mainQuota;
      if (q) {
        const pct = Math.max(0, Math.min(100, q.remainingPct));
        const quotaSummary = `${q.remaining.toFixed(1)} / ${q.total.toFixed(1)} ${q.unit.toUpperCase()} left (${pct.toFixed(1)}%)`;
        doc
          .fillColor(line.isLowQuota ? '#DC2626' : '#1E293B')
          .font(boldFont)
          .fontSize(9.5)
          .text(quotaSummary, 52, y + 48, { width: 320 });

        if (line.isLowQuota) {
          doc
            .fillColor('#DC2626')
            .font(boldFont)
            .fontSize(8)
            .text('LOW QUOTA', 390, y + 49, { width: 152, align: 'right' });
        }

        // Vector progress bar background + filled bar
        const barX = 52;
        const barY = y + 65;
        const barW = pageWidth - 24;
        doc.roundedRect(barX, barY, barW, 8, 4).fill('#E2E8F0');
        if (pct > 0) {
          doc.roundedRect(barX, barY, Math.max(6, (barW * pct) / 100), 8, 4).fill(barColor);
        }

        // Sub-line: average daily usage & estimated run-out
        const avgStr =
          hist?.avgPerDay !== null && hist?.avgPerDay !== undefined
            ? `Avg: ${hist.avgPerDay.toFixed(1)} ${q.unit.toUpperCase()}/day`
            : '';
        const runOutStr = hist?.estimatedRunsOutAt
          ? `Est. runs out: ${fmtDate(hist.estimatedRunsOutAt)}`
          : '';
        const metaStr = [avgStr, runOutStr].filter(Boolean).join('   •   ');
        if (metaStr) {
          doc
            .fillColor('#64748B')
            .font(regularFont)
            .fontSize(8)
            .text(metaStr, 52, y + 79, { width: barW });
        }
      }

      // Embedded vector Daily Usage bar chart when >= 2 days recorded
      if (hasChart) {
        const chartX = 52;
        const chartY = y + 98;
        const chartW = pageWidth - 24;
        const chartH = 42;
        const maxVal = Math.max(0.1, ...chartPoints.map((p) => p.used));
        const slotW = chartW / chartPoints.length;

        // Baseline
        doc
          .moveTo(chartX, chartY + chartH)
          .lineTo(chartX + chartW, chartY + chartH)
          .lineWidth(0.5)
          .stroke('#CBD5E1');

        chartPoints.forEach((pt, idx) => {
          const bw = Math.max(4, Math.min(22, slotW - 4));
          const bh = Math.max(2, (pt.used / maxVal) * (chartH - 6));
          const bx = chartX + idx * slotW + (slotW - bw) / 2;
          const by = chartY + chartH - bh;
          doc.roundedRect(bx, by, bw, bh, 2).fill(carrierColor);
        });

        doc
          .fillColor('#94A3B8')
          .font(regularFont)
          .fontSize(7)
          .text(
            `Daily usage (${chartPoints[0].date.slice(5)} → ${chartPoints[chartPoints.length - 1].date.slice(5)})`,
            chartX,
            chartY + chartH + 3,
            { width: chartW },
          );
      }

      y += cardH + 10;
    }
  }

  // Footer
  doc
    .fillColor('#94A3B8')
    .font(regularFont)
    .fontSize(8)
    .text(
      'Generated locally by Klue Telecom Portal (Node.js Native Engine)',
      40,
      doc.page.height - 34,
      { width: pageWidth, align: 'center' },
    );

  doc.end();
  return done;
}
