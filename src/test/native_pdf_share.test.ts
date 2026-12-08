import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  tauriInvoke: vi.fn(),
  saveAndSharePdf: vi.fn(),
  printHtml: vi.fn(),
  isNativePlatform: vi.fn(() => false),
  getPlatform: vi.fn(() => 'web'),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.tauriInvoke,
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
  detectNativePdfPlatform,
  printHtmlNativeAndroid,
  sanitizeNativePdfFilename,
  saveOrSharePdfNative,
  uint8ArrayToBase64,
} from '@/lib/pdf/nativePdfShare';
import { shareA4PdfViaWhatsApp } from '@/lib/pdf/pythonPrintClient';

describe('Native Windows EXE & Android APK One-Tap Save / Share Bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    mocks.isNativePlatform.mockReturnValue(false);
    mocks.getPlatform.mockReturnValue('web');
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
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

  it('routes Windows Tauri EXE PDF saves through save_and_open_pdf IPC & opens WhatsApp link on share', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    mocks.tauriInvoke.mockResolvedValue({
      file_path: 'C:\\Users\\Test\\Downloads\\BLS-Reports\\BLS_Challan.pdf',
      filename: 'BLS_Challan.pdf',
      bytes_written: 12,
      opened: true,
    });

    const bytes = new TextEncoder().encode('%PDF-1.4 test');
    const saveRes = await saveOrSharePdfNative(bytes, {
      filename: 'BLS Challan',
      openAfterSave: true,
      action: 'save',
    });

    expect(saveRes.handled).toBe(true);
    expect(saveRes.platform).toBe('tauri');
    expect(saveRes.filePath).toContain('BLS_Challan.pdf');
    expect(mocks.tauriInvoke).toHaveBeenCalledWith('save_and_open_pdf', {
      filename: 'BLS_Challan.pdf',
      base64Data: uint8ArrayToBase64(bytes),
      openAfterSave: true,
      openFolder: false,
    });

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
      openFolder: true,
    });
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining('https://wa.me/923001234567'),
      '_blank',
      'noopener,noreferrer'
    );
  });

  it('routes Android Capacitor APK PDF Share/WhatsApp & Print Spooler via PdfShare plugin', async () => {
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
