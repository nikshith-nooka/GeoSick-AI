/**
 * Opens a printable scan report. It is the user's own record, not an official document.
 */

import type { AnalysisResult } from '../types';

export interface AuditReportData {
    ticketId?: string;
    hazardType?: string;
    locationName?: string;
    coordinates?: string;
    analysis: AnalysisResult;
    imageUrl?: string | null;
    timestamp?: string;
}

const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export function exportAuditReportToPrint(data: AuditReportData) {
    const printWindow = window.open('', '_blank', 'width=850,height=1000');
    if (!printWindow) {
        alert('Please allow popups to open the printable report.');
        return;
    }

    const dateStr = esc(data.timestamp || new Date().toLocaleString());
    const ticketStr = esc(data.ticketId || 'Not saved');
    const coords = esc(data.coordinates || 'Not recorded');

    const hazardsHtml = (data.analysis.hazards || []).map((h, i) => `
        <tr>
            <td style="padding: 10px; border: 1px solid #e2e8f0; font-weight: bold; color: #1e293b;">#${i + 1} ${esc(h.hazard)}</td>
            <td style="padding: 10px; border: 1px solid #e2e8f0; color: #475569;">${esc(h.description)}</td>
        </tr>
    `).join('');

    const diseasesHtml = (data.analysis.diseases || []).map(d => `
        <div style="margin-bottom: 14px; padding: 12px; background: #f8fafc; border-left: 4px solid #3b82f6; border-radius: 4px;">
            <div style="font-weight: bold; color: #1e3a8a; font-size: 14px;">${esc(d.name)}</div>
            <div style="font-size: 12px; color: #475569; margin: 4px 0;"><strong>Cause:</strong> ${esc(d.cause)}</div>
            <div style="font-size: 12px; color: #166534; margin-top: 4px;"><strong>Precautions:</strong></div>
            <ul style="margin: 4px 0 0 16px; padding: 0; font-size: 12px; color: #334155;">
                ${(d.precautions || []).map(p => `<li>${esc(p)}</li>`).join('')}
            </ul>
        </div>
    `).join('');

    const html = `
    <!DOCTYPE html>
    <html>
    <head>
        <title>GeoSick Scan Report - ${ticketStr}</title>
        <style>
            @media print {
                body { margin: 0; padding: 20mm; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
                .no-print { display: none !important; }
            }
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; line-height: 1.5; padding: 30px; }
            .header-bar { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #1e40af; padding-bottom: 12px; margin-bottom: 20px; }
            .title { font-size: 22px; font-weight: 800; color: #1e40af; letter-spacing: -0.5px; }
            .badge { background: #fee2e2; color: #991b1b; padding: 4px 10px; border-radius: 9999px; font-size: 12px; font-weight: bold; border: 1px solid #fca5a5; }
            .meta-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; background: #f1f5f9; padding: 14px; border-radius: 8px; margin-bottom: 20px; font-size: 13px; }
            .section-title { font-size: 15px; font-weight: bold; color: #1e293b; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; margin: 20px 0 10px 0; }
            table { width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 12px; }
            th { background: #1e40af; color: white; padding: 8px 10px; text-align: left; font-size: 12px; }
            .footer { margin-top: 30px; pt: 10px; border-top: 1px dashed #cbd5e1; font-size: 11px; color: #64748b; text-align: center; }
            .print-btn { background: #1e40af; color: white; border: none; padding: 10px 20px; border-radius: 6px; font-weight: bold; cursor: pointer; margin-bottom: 20px; }
        </style>
    </head>
    <body>
        <div class="no-print" style="text-align: right;">
            <button class="print-btn" onclick="window.print()">🖨️ Print / Save as PDF</button>
        </div>

        <div class="header-bar">
            <div>
                <div class="title">GEOSICK PHOTO SCAN REPORT</div>
                <div style="font-size: 12px; color: #64748b;">Automatic result from an experimental image model. Not checked by a person.</div>
            </div>
            <div class="badge">NOT AN OFFICIAL DOCUMENT</div>
        </div>

        <div class="meta-grid">
            <div><strong>Issue Number:</strong> ${ticketStr}</div>
            <div><strong>Timestamp:</strong> ${dateStr}</div>
            <div><strong>Location:</strong> ${coords}</div>
        </div>

        ${data.imageUrl ? `
            <div class="section-title">Photo</div>
            <div style="text-align: center; margin-bottom: 16px;">
                <img src="${esc(data.imageUrl)}" style="max-width: 100%; max-height: 260px; border-radius: 8px; border: 1px solid #cbd5e1;" />
            </div>
        ` : ''}

        <div class="section-title">Possible Hazards</div>
        <table>
            <thead>
                <tr>
                    <th style="width: 30%;">Hazard</th>
                    <th style="width: 70%;">Description</th>
                </tr>
            </thead>
            <tbody>
                ${hazardsHtml || '<tr><td colspan="2" style="padding: 10px;">None identified. This does not mean the area is safe.</td></tr>'}
            </tbody>
        </table>

        <div class="section-title">Possible Health Risks</div>
        ${diseasesHtml || '<p style="font-size: 12px;">None listed.</p>'}

        <div class="section-title">Summary</div>
        <p style="font-size: 12px; color: #334155; background: #fafafa; padding: 12px; border-radius: 6px; border: 1px solid #e5e7eb;">
            ${esc(data.analysis.summary)}
        </p>

        <div class="footer">
            For information only. It does not replace a doctor or an official inspection.
        </div>
    </body>
    </html>
    `;

    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
}
