import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  tauriInvoke: vi.fn(),
  shellOpen: vi.fn(),
  saveAndSharePdf: vi.fn(),
  printHtml: vi.fn(),
  isNativePlatform: vi.fn(() => false),
  getPlatform: vi.fn(() => 'web'),
  toastSuccess: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.tauriInvoke,
}));

vi.mock('@tauri-apps/plugin-shell', () => ({
  open: mocks.shellOpen,
}));

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: mocks.isNativePlatform,
    getPlatform: mocks.getPlatform,
  },
  registerPlugin: vi.fn(() => ({
    saveAndSharePdf: mocks.saveAndSharePdf,
    printHtml: mocks.printHtml,
  })),
}));

import {
  WEB_BLOB_REVOKE_DELAY_MS,
  deliverPdfOnWeb,
  detectNativePdfPlatform,
  printHtmlNativeAndroid,
  sanitizeNativePdfFilename,
  saveOrSharePdfNative,
  uint8ArrayToBase64,
} from '@/lib/pdf/nativePdfShare';
import { shareA4PdfViaWhatsApp, triggerPdfBlobDownload } from '@/lib/pdf/pythonPrintClient';
import { exportSubjectWiseDiaryPdf } from '@/lib/pdf/diaryPdfGenerator';

describe('Native Windows EXE & Android APK PDF Delivery Bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    mocks.isNativePlatform.mockReturnValue(false);
    mocks.getPlatform.mockReturnValue('web');
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sanitizes native PDF filenames against traversal and forces .pdf extension', () => {
    expect(sanitizeNativePdfFilename('../Fee Challan/Ali #01')).toBe('Fee_Challan_Ali_01.pdf');
    expect(sanitizeNativePdfFilename('report.pdf')).toBe('report.pdf');
  });

  it('detects platform correctly across Web, Tauri Desktop, and Capacitor Android', () => {
    expect(detectNativePdfPlatform()).toBe('web');

    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    expect(detectNativePdfPlatform()).toBe('tauri');
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;

    mocks.isNativePlatform.mockReturnValue(true);
    mocks.getPlatform.mockReturnValue('android');
    expect(detectNativePdfPlatform()).toBe('android');
  });

  it('routes Windows Tauri EXE PDFs directly to external browser via save_and_open_pdf (openInBrowser: true) and preserves WhatsApp share folder flow', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    mocks.shellOpen.mockResolvedValue(undefined);
    mocks.tauriInvoke.mockResolvedValue({
      file_path: 'C:\\Users\\Test\\Downloads\\BLS-Reports\\BLS_Challan.pdf',
      filename: 'BLS_Challan.pdf',
      bytes_written: 12,
      opened: true,
      opened_in_browser: true,
    });

    const bytes = new TextEncoder().encode('%PDF-1.4 test');
    const saveRes = await saveOrSharePdfNative(bytes, {
      filename: 'BLS Challan',
      openAfterSave: true,
      action: 'open',
    });

    expect(saveRes.handled).toBe(true);
    expect(saveRes.platform).toBe('tauri');
    expect(saveRes.method).toBe('tauri_opened_in_browser');
    expect(saveRes.filePath).toContain('BLS_Challan.pdf');
    expect(mocks.tauriInvoke).toHaveBeenCalledWith('save_and_open_pdf', {
      filename: 'BLS_Challan.pdf',
      base64Data: uint8ArrayToBase64(bytes),
      openAfterSave: true,
      openInBrowser: true,
      openFolder: false,
    });

    // triggerPdfBlobDownload also routes Tauri Desktop EXE to external browser
    mocks.tauriInvoke.mockClear();
    expect(triggerPdfBlobDownload(bytes, 'Fee_Receipt.pdf')).toBe(true);
    await Promise.resolve();
    expect(mocks.tauriInvoke).toHaveBeenCalledWith('save_and_open_pdf', {
      filename: 'Fee_Receipt.pdf',
      base64Data: uint8ArrayToBase64(bytes),
      openAfterSave: true,
      openInBrowser: true,
      openFolder: false,
    });

    // Fallback reporting when no external browser exe was found
    mocks.tauriInvoke.mockResolvedValueOnce({
      file_path: 'C:\\Users\\Test\\Downloads\\BLS-Reports\\Fallback.pdf',
      filename: 'Fallback.pdf',
      bytes_written: 12,
      opened: true,
      opened_in_browser: false,
    });
    const fallbackRes = await saveOrSharePdfNative(bytes, {
      filename: 'Fallback.pdf',
      action: 'open',
    });
    expect(fallbackRes.method).toBe('tauri_saved_and_opened');

    // Share mode reveals Explorer folder + opens WhatsApp URL for +923... normalized phone
    const shareRes = await saveOrSharePdfNative(bytes, {
      filename: 'BLS_Challan.pdf',
      title: 'Fee Challan',
      text: 'Challan attached',
      shareToWhatsApp: true,
      phone: '03001234567',
      action: 'share',
    });

    expect(shareRes.handled).toBe(true);
    expect(shareRes.method).toBe('tauri_saved_folder_and_wa');
    expect(mocks.tauriInvoke).toHaveBeenLastCalledWith('save_and_open_pdf', {
      filename: 'BLS_Challan.pdf',
      base64Data: uint8ArrayToBase64(bytes),
      openAfterSave: false,
      openInBrowser: false,
      openFolder: true,
    });
    expect(mocks.shellOpen).toHaveBeenCalledWith(
      expect.stringContaining('https://web.whatsapp.com/send?phone=923001234567')
    );
  });

  it('directly downloads PDFs to Downloads/BLS School on Android APK with confirmation toast (no forced viewer)', async () => {
    mocks.isNativePlatform.mockReturnValue(true);
    mocks.getPlatform.mockReturnValue('android');
    mocks.saveAndSharePdf.mockResolvedValue({
      ok: true,
      filename: 'Challan_102.pdf',
      method: 'android_direct_download',
      filePath: 'content://media/external/downloads/42',
      displayPath: 'Downloads/BLS School/Challan_102.pdf',
    });

    const bytes = new TextEncoder().encode('%PDF-1.4 challan');
    // Even if caller passes action: 'open', non-share Android APK requests force direct download ('save')
    const res = await saveOrSharePdfNative(bytes, {
      filename: 'Challan_102.pdf',
      title: 'Fee Challan',
      action: 'open',
    });

    expect(res.handled).toBe(true);
    expect(res.platform).toBe('android');
    expect(res.method).toBe('android_direct_download');
    expect(res.displayPath).toBe('Downloads/BLS School/Challan_102.pdf');
    expect(mocks.saveAndSharePdf).toHaveBeenCalledWith({
      filename: 'Challan_102.pdf',
      base64Data: uint8ArrayToBase64(bytes),
      title: 'Fee Challan',
      text: 'Fee Challan',
      shareToWhatsApp: false,
      targetPhone: undefined,
      action: 'save',
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      'PDF downloaded to Downloads/BLS School/Challan_102.pdf'
    );

    // exportSubjectWiseDiaryPdf on Android APK also performs direct download
    mocks.saveAndSharePdf.mockClear();
    const diaryOutcome = exportSubjectWiseDiaryPdf({
      className: 'Class 5',
      studentName: 'Sara',
      studentRegNo: 'BLS-10',
      diaryDate: '2026-12-21',
      entries: [],
    });
    expect(diaryOutcome.outcome).toBe('downloaded');
    await Promise.resolve();
    expect(mocks.saveAndSharePdf).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'save',
        shareToWhatsApp: false,
      })
    );
  });

  it('routes Android Capacitor APK explicit WhatsApp Share & Print Spooler via PdfShare plugin', async () => {
    mocks.isNativePlatform.mockReturnValue(true);
    mocks.getPlatform.mockReturnValue('android');
    mocks.saveAndSharePdf.mockResolvedValue({
      ok: true,
      filename: 'Receipt_101.pdf',
      method: 'whatsapp',
      filePath: '/data/user/0/com.bls.school.management/cache/shared_pdfs/Receipt_101.pdf',
    });
    mocks.printHtml.mockResolvedValue({ ok: true, method: 'android_print_manager' });

    const bytes = new TextEncoder().encode('%PDF-1.4 receipt');
    const res = await saveOrSharePdfNative(bytes, {
      filename: 'Receipt_101.pdf',
      title: 'Official Receipt',
      text: 'Fee Receipt #101',
      shareToWhatsApp: true,
      phone: '03129876543',
      action: 'share',
    });

    expect(res.handled).toBe(true);
    expect(res.platform).toBe('android');
    expect(res.method).toBe('whatsapp');
    expect(mocks.saveAndSharePdf).toHaveBeenCalledWith({
      filename: 'Receipt_101.pdf',
      base64Data: uint8ArrayToBase64(bytes),
      title: 'Official Receipt',
      text: 'Fee Receipt #101',
      shareToWhatsApp: true,
      targetPhone: '923129876543',
      action: 'share',
    });

    const printed = await printHtmlNativeAndroid('<html><body>Hello</body></html>', 'Test Job');
    expect(printed).toBe(true);
    expect(mocks.printHtml).toHaveBeenCalledWith({
      html: '<html><body>Hello</body></html>',
      jobName: 'Test Job',
    });
  });

  it('opens PDFs in a new _blank browser tab on Web with delayed 60s revoke and falls back to download when popup blocked', async () => {
    vi.useFakeTimers();
    const createUrlMock = vi.fn().mockReturnValue('blob:web-pdf-1');
    const revokeUrlMock = vi.fn();
    URL.createObjectURL = createUrlMock;
    URL.revokeObjectURL = revokeUrlMock;

    // 1. Popup allowed -> opens in _blank tab with noopener,noreferrer and 60s revoke delay
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    const bytes = new TextEncoder().encode('%PDF-1.4 web-open');

    const openRes = await saveOrSharePdfNative(bytes, {
      filename: 'Web_Challan.pdf',
      action: 'open',
    });

    expect(openRes).toEqual({
      handled: true,
      platform: 'web',
      method: 'web_new_tab',
      filename: 'Web_Challan.pdf',
    });
    expect(openSpy).toHaveBeenCalledWith('blob:web-pdf-1', '_blank', 'noopener,noreferrer');
    expect(revokeUrlMock).not.toHaveBeenCalled();

    vi.advanceTimersByTime(WEB_BLOB_REVOKE_DELAY_MS - 100);
    expect(revokeUrlMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(revokeUrlMock).toHaveBeenCalledWith('blob:web-pdf-1');

    // 2. Popup blocked -> falls back to direct <a download> using the SAME blob URL + 60s revoke
    createUrlMock.mockReturnValue('blob:web-pdf-2');
    revokeUrlMock.mockClear();
    openSpy.mockReturnValue(null);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const fallbackRes = deliverPdfOnWeb(bytes, 'Popup_Blocked.pdf', 'open');
    expect(fallbackRes).toEqual({ handled: true, method: 'web_download_fallback' });
    expect(createUrlMock).toHaveBeenCalledTimes(2);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlMock).not.toHaveBeenCalled();

    vi.advanceTimersByTime(WEB_BLOB_REVOKE_DELAY_MS);
    expect(revokeUrlMock).toHaveBeenCalledWith('blob:web-pdf-2');

    // 3. Explicit save mode -> direct <a download> without calling window.open
    openSpy.mockClear();
    clickSpy.mockClear();
    createUrlMock.mockReturnValue('blob:web-pdf-3');
    const saveRes = await saveOrSharePdfNative(bytes, {
      filename: 'Direct_Save.pdf',
      action: 'save',
    });
    expect(saveRes).toEqual({
      handled: true,
      platform: 'web',
      method: 'web_download',
      filename: 'Direct_Save.pdf',
    });
    expect(openSpy).not.toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('shares generated client A4 challan PDF via shareA4PdfViaWhatsApp when offline', async () => {
    mocks.isNativePlatform.mockReturnValue(true);
    mocks.getPlatform.mockReturnValue('android');
    mocks.saveAndSharePdf.mockResolvedValue({
      ok: true,
      filename: 'Challan_Ali.pdf',
      method: 'whatsapp',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('offline'))
    );

    const result = await shareA4PdfViaWhatsApp(
      'challan',
      {
        studentName: 'Ali Khan',
        voucherNo: 'CH-99',
        totalFee: 3000,
        balance: 3000,
      },
      'Challan_Ali.pdf',
      {
        title: 'Challan Ali Khan',
        text: 'Monthly Fee Challan',
        phone: '03005551234',
      }
    );

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('client_pdf');
    expect(result.nativeResult?.method).toBe('whatsapp');
    expect(mocks.saveAndSharePdf).toHaveBeenCalledTimes(1);
    const callArg = mocks.saveAndSharePdf.mock.calls[0][0];
    expect(atob(callArg.base64Data).startsWith('%PDF-1.4')).toBe(true);
  });
});
