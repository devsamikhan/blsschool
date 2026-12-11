import React, { useContext, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/button';
import { FileDown, Printer } from 'lucide-react';
import { toast } from 'sonner';
import blsLogo from '../../assets/logo-bls.jpeg';
import { AuthContext } from '@/contexts/AuthContext/AuthContext';
import { getActiveTenantRecord } from '@/lib/saas/tenantManager';
import {
  type A4ReportPayload,
  type A4ReportSection,
  downloadA4ReportViaPythonOrPrint,
  resolveCurrentPrintActor,
} from '@/lib/pdf/pythonPrintClient';

interface ReportTemplateProps {
  title: string;
  subtitle?: string;
  docRef?: string;
  reportData?: Partial<A4ReportPayload>;
  children: React.ReactNode;
}

export function ReportTemplate({
  title,
  subtitle,
  docRef,
  reportData,
  children,
}: ReportTemplateProps) {
  const reactId = useId();
  const cid = reactId.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || 'BLS';
  const paperRef = useRef<HTMLDivElement>(null);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);

  const printActor = useMemo(() => resolveCurrentPrintActor(), []);
  const authContext = useContext(AuthContext);
  const schoolName = useMemo(
    () =>
      authContext?.activeTenant?.schoolName ||
      getActiveTenantRecord()?.schoolName ||
      (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
      'BLS School System',
    [authContext?.activeTenant?.schoolName]
  );
  const schoolAddress = useMemo(
    () => authContext?.activeTenant?.address || getActiveTenantRecord()?.address || 'Mianwali, Punjab, Pakistan',
    [authContext?.activeTenant?.address]
  );

  const handlePrint = () => {
    window.print();
  };

  const currentYear = useMemo(() => new Date().getFullYear(), []);
  const dateStr = useMemo(
    () =>
      new Date().toLocaleDateString('en-US', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }),
    []
  );
  const printedTimestamp = useMemo(() => new Date().toLocaleString('en-GB'), []);

  const handleDownloadPythonA4Pdf = async () => {
    setIsGeneratingPdf(true);
    try {
      const effectiveSchoolName = reportData?.schoolName || schoolName;

      let extractedHeaders: string[] | undefined = reportData?.headers;
      let extractedRows: Array<Array<string | number>> | undefined = reportData?.rows;
      let extractedSections: A4ReportSection[] | undefined = reportData?.sections;

      if (!extractedSections && !extractedHeaders && !extractedRows && paperRef.current) {
        const innerTables = Array.from(
          paperRef.current.querySelectorAll('table:not(.a4-table)')
        );
        if (innerTables.length > 0) {
          extractedSections = innerTables.map((tbl, idx) => {
            const headers = Array.from(tbl.querySelectorAll('thead th, thead td')).map(
              (el) => (el.textContent || '').trim()
            );
            const rows = Array.from(tbl.querySelectorAll('tbody tr')).map((tr) =>
              Array.from(tr.querySelectorAll('td, th')).map((td) => (td.textContent || '').trim())
            );
            let heading = '';
            const prevEl = tbl.previousElementSibling || tbl.parentElement?.previousElementSibling;
            if (prevEl && /^H[1-6]|P|DIV$/.test(prevEl.tagName)) {
              const candidate = (prevEl.textContent || '').trim();
              if (candidate && candidate.length <= 100) {
                heading = candidate;
              }
            }
            return {
              heading: heading || (innerTables.length > 1 ? `Section ${idx + 1}` : title),
              headers,
              rows,
            };
          });
          extractedHeaders = extractedSections[0]?.headers;
          extractedRows = extractedSections[0]?.rows;
        }
      }

      const downloaded = await downloadA4ReportViaPythonOrPrint(
        {
          title,
          subtitle,
          docRef: docRef || `ADM-REF: ${currentYear}`,
          schoolName: effectiveSchoolName,
          printedBy: printActor.label,
          printedByName: printActor.name,
          printedByRole: printActor.roleLabel,
          printedAt: printedTimestamp,
          headers: extractedHeaders,
          rows: extractedRows,
          sections: extractedSections,
          htmlContent: paperRef.current?.innerHTML,
          ...reportData,
        },
        () => {
          toast.info('PDF generation unavailable — opening browser A4 Print Preview.');
          handlePrint();
        }
      );

      if (downloaded) {
        toast.success('Official A4 PDF downloaded.');
      }
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  return (
    <>
      <style>
        {`
          /* --- GLOBAL RESET FOR COMPONENT --- */
          .report-root-container *, .report-root-container *:before, .report-root-container *:after {
            box-sizing: border-box !important;
          }

          /* --- WEB VIEW STYLES --- */
          @media screen {
            .app-report-container {
              min-height: 100vh;
              width: 100%;
              min-width: 0;
              background: #f1f5f9;
              padding: clamp(12px, 3vw, 40px) clamp(8px, 3vw, 20px);
              display: flex;
              flex-direction: column;
              align-items: center;
              border-radius: 1rem;
            }
            .dark .app-report-container {
              background: #0f172a;
            }
            .a4-paper {
              width: 100%;
              max-width: 210mm;
              min-width: 0;
              min-height: 297mm;
              background: #ffffff;
              color: #0f172a;
              box-shadow: 0 0 0 1px rgba(0,0,0,0.05), 0 25px 50px -12px rgba(0, 0, 0, 0.1);
              padding: clamp(14px, 4vw, 20mm);
              position: relative;
              margin: 0 auto;
              border-radius: 0.5rem;
              overflow-x: hidden;
            }
            .a4-table {
              display: block;
              width: 100%;
              max-width: 100%;
              table-layout: fixed;
            }
            .a4-table > thead,
            .a4-table > tbody,
            .a4-table > tfoot,
            .a4-table > thead > tr,
            .a4-table > tbody > tr,
            .a4-table > tfoot > tr,
            .a4-table > thead > tr > td,
            .a4-table > tbody > tr > td,
            .a4-table > tfoot > tr > td {
              display: block;
              width: 100%;
              min-width: 0;
            }
          }

          @media screen and (max-width: 767px) {
            .app-report-container {
              min-height: auto;
            }
            .a4-paper {
              min-height: auto;
            }
          }

          /* --- PRINT ENGINE (PIXEL PERFECT ALIGNMENT) --- */
          @media print {
            @page {
              size: A4 portrait;
              margin: 12mm;
            }

            body {
              visibility: hidden !important;
              margin: 0 !important;
              padding: 0 !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }

            .printable-zone, .printable-zone * {
              visibility: visible !important;
            }

            .printable-zone {
              width: 100% !important;
              max-width: 186mm !important;
              margin: 0 auto !important;
              padding: 0 !important;
              background: white !important;
            }

            /* Clean UI for print */
            .no-print, .print\\:hidden, button, nav, aside, header {
              display: none !important;
            }

            .a4-paper {
              width: 100% !important;
              max-width: 186mm !important;
              min-height: 0 !important;
              padding: 0 !important;
              margin: 0 auto !important;
              box-shadow: none !important;
              overflow: visible !important;
            }

            .a4-table {
              width: 100% !important;
              display: table !important;
            }

            thead { display: table-header-group !important; }
            tfoot { display: table-footer-group !important; }
          }

          .watermark-bg {
            display: none !important;
          }
        `}
      </style>

      <div className="report-root-container app-report-container printable-zone">
        {/* Floating Print Toolbar */}
        <div className="print:hidden w-full max-w-[210mm] grid grid-cols-1 min-[380px]:grid-cols-2 sm:flex sm:flex-wrap sm:justify-center gap-2.5 sm:gap-3 mb-4 sm:mb-10 sticky top-0 py-2.5 sm:py-4 z-20 backdrop-blur-sm bg-slate-50/10 rounded-b-3xl">
          <Button
            type="button"
            variant="outline"
            disabled={isGeneratingPdf}
            onClick={() => void handleDownloadPythonA4Pdf()}
            size="lg"
            className="w-full sm:w-auto rounded-xl bg-white dark:bg-slate-900 border-2 border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white shadow-md px-4 sm:px-7 min-h-[44px] h-12 sm:h-14 max-w-full whitespace-normal text-center leading-tight hover:scale-[1.02] transition-transform"
          >
            <FileDown className="h-4 w-4 shrink-0" />
            <span className="font-bold uppercase tracking-wider sm:tracking-widest text-[11px] sm:text-xs">
              {isGeneratingPdf ? 'Generating PDF...' : 'Download A4 PDF'}
            </span>
          </Button>
          <Button
            onClick={handlePrint}
            size="lg"
            className="w-full sm:w-auto rounded-xl bg-slate-900 hover:bg-slate-800 text-white border-2 border-slate-800 shadow-xl px-4 sm:px-10 min-h-[44px] h-12 sm:h-14 max-w-full whitespace-normal text-center leading-tight hover:scale-[1.02] transition-transform"
          >
            <Printer className="h-4 w-4 shrink-0" />
            <span className="font-bold uppercase tracking-wider sm:tracking-widest text-[11px] sm:text-xs">Print Official Report</span>
          </Button>
        </div>

        <div ref={paperRef} className="a4-paper font-sans bg-white text-slate-900">
          <div className="watermark-bg">{schoolName}</div>

          <table className="w-full border-collapse a4-table">
            <thead>
              <tr>
                <td className="p-0">
                  <div className="pb-4 mb-6 sm:mb-8 border-b-2 border-slate-900 text-center">
                    <div className="flex flex-col items-center gap-2 min-w-0">
                      <img src={blsLogo} alt="Logo" className="h-10 w-auto mb-1" />
                      <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight uppercase underline underline-offset-8 decoration-slate-900 break-words">
                        {schoolName}
                      </h1>
                      <p className="text-[10px] font-bold text-slate-500 uppercase tracking-[0.15em] sm:tracking-[0.4em] mt-1 italic break-words">
                        Knowledge is Power • Established Excellence
                      </p>
                    </div>
                    <div className="mt-6 sm:mt-8 min-w-0">
                      <h2 className="text-lg sm:text-xl font-bold text-slate-900 uppercase leading-tight mb-1 tracking-wider sm:tracking-widest break-words">
                        {title}
                      </h2>
                      <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider sm:tracking-widest font-mono break-words">
                        {docRef || `ADM-REF: ${currentYear}`} | {dateStr}
                      </p>
                    </div>
                  </div>
                </td>
              </tr>
            </thead>

            <tbody>
              <tr>
                <td className="p-0">
                  <div className="py-1 min-w-0">
                    {subtitle && (
                      <div className="mb-6 sm:mb-10 pb-4 border-b border-slate-200 min-w-0">
                        <p className="text-sm font-bold text-slate-900 uppercase tracking-tight italic decoration-slate-900 break-words">
                          Subject: {subtitle}
                        </p>
                      </div>
                    )}
                    <div className="relative z-10 w-full min-w-0 text-[13px]">
                      {children}
                    </div>
                  </div>
                </td>
              </tr>
            </tbody>

            <tfoot>
              <tr>
                <td className="p-0 pt-12 sm:pt-20 print:pt-20">
                  <div className="grid grid-cols-1 min-[420px]:grid-cols-2 print:grid-cols-2 gap-6 sm:gap-8">
                    <div className="p-2 sm:p-4 text-center min-w-0">
                      <div className="border-b-2 border-slate-900 mb-2 h-10 w-full max-w-[12rem] mx-auto" />
                      <p className="text-[10px] font-bold text-slate-900 uppercase tracking-widest">Office Signature</p>
                      <p className="text-[8px] font-medium text-slate-500 uppercase mt-1 italic">Verified Registrar Registry</p>
                    </div>
                    <div className="p-2 sm:p-4 text-center min-w-0">
                      <div className="border-b-2 border-slate-900 mb-2 h-10 w-full max-w-[12rem] mx-auto" />
                      <p className="text-[10px] font-bold text-slate-900 uppercase tracking-widest">Executive Signature</p>
                      <p className="text-[8px] font-medium text-slate-500 uppercase mt-1 italic">School Principal Approval</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap justify-between items-center gap-2 text-[8px] font-bold text-slate-600 pt-3 mt-4 border-t border-slate-200 uppercase tracking-tight">
                    <p>Institutional Record • {schoolAddress} • {schoolName} • Digital Archive</p>
                    <p className="font-mono">
                      Printed By: {printActor.label} • {printedTimestamp} • CID: {cid}
                    </p>
                  </div>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </>
  );
}
