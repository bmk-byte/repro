// Certificate PDF (brief §2.2). The verification code lets anyone check the
// certificate at /sawasawa/verify/<code>, which shows name, cycle and status only.

import { logExport } from '../../data/api';

export interface CertificateData {
  fullName: string;
  cycleTitle: string;
  startDate: string;
  endDate: string;
  certifiedAt: string;
  verificationCode: string;
  organisationId: string | null;
}

export interface CertificateLabels {
  heading: string;
  certifies: string;
  completed: string;
  dates: string;
  verify: string;
  code: string;
}

export function verificationUrl(code: string, origin = window.location.origin): string {
  return `${origin}/sawasawa/verify/${encodeURIComponent(code)}`;
}

export async function downloadCertificate(c: CertificateData, labels: CertificateLabels) {
  await logExport('ssc_certificate', c.organisationId, { code: c.verificationCode });
  const { default: jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape' });
  const w = doc.internal.pageSize.getWidth();
  doc.setDrawColor(156, 29, 32);
  doc.setLineWidth(2);
  doc.rect(10, 10, w - 20, doc.internal.pageSize.getHeight() - 20);
  doc.setTextColor(156, 29, 32);
  doc.setFontSize(28);
  doc.text(labels.heading, w / 2, 45, { align: 'center' });
  doc.setTextColor(40, 40, 40);
  doc.setFontSize(14);
  doc.text(labels.certifies, w / 2, 65, { align: 'center' });
  doc.setFontSize(24);
  doc.text(c.fullName, w / 2, 82, { align: 'center' });
  doc.setFontSize(14);
  doc.text(labels.completed, w / 2, 98, { align: 'center' });
  doc.setFontSize(18);
  doc.text(c.cycleTitle, w / 2, 112, { align: 'center' });
  doc.setFontSize(12);
  doc.text(`${labels.dates}: ${c.startDate} – ${c.endDate}`, w / 2, 126, { align: 'center' });
  doc.setFontSize(10);
  doc.text(`${labels.code}: ${c.verificationCode}`, w / 2, 165, { align: 'center' });
  doc.text(`${labels.verify}: ${verificationUrl(c.verificationCode)}`, w / 2, 172, { align: 'center' });
  doc.save(`certificate_${c.verificationCode}.pdf`);
}
