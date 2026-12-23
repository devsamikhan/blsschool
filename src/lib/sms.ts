import { toast } from 'sonner';
import { formatPkPhone } from '@/lib/phoneUtils';
import { normalizeWhatsAppPhone } from '@/lib/whatsapp';

export interface OpenSmsOptions {
  phone: string;
  message: string;
  recipientName?: string;
}

export interface OpenSmsResult {
  ok: boolean;
  method: 'sms' | 'clipboard' | 'invalid';
  url?: string;
}

const MOBILE_UA_RE = /android|iphone|ipad|ipod|windows phone|mobile/i;

function isMobileSmsRuntime(): boolean {
  if (typeof navigator === 'undefined') return false;
  return MOBILE_UA_RE.test(navigator.userAgent || '');
}

async function copySmsTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds a sanitized `sms:+923...?body=...` URI using canonical Pakistani / E.164 normalization.
 * Returns `null` when the phone number is empty or invalid.
 */
export function buildSmsUrl(phone: string, message: string): string | null {
  const digits = normalizeWhatsAppPhone(phone);
  if (!digits) {
    const formatted = formatPkPhone(phone).replace(/[^\d+]/g, '');
    if (!/^\+\d{10,15}$/.test(formatted)) {
      return null;
    }
    const cleanBody = typeof message === 'string' ? message.trim() : '';
    return cleanBody
      ? `sms:${formatted}?body=${encodeURIComponent(cleanBody)}`
      : `sms:${formatted}`;
  }

  const sanitizedNumber = `+${digits.replace(/\D/g, '')}`;
  if (!/^\+\d{10,15}$/.test(sanitizedNumber)) {
    return null;
  }

  const cleanBody = typeof message === 'string' ? message.trim() : '';
  return cleanBody
    ? `sms:${sanitizedNumber}?body=${encodeURIComponent(cleanBody)}`
    : `sms:${sanitizedNumber}`;
}

/**
 * Launches the native SMS composer (`sms:+923...?body=...`) on mobile devices,
 * and falls back gracefully to copying the message to clipboard on desktop or
 * when the phone number is missing/invalid.
 */
export async function openSms({
  phone,
  message,
  recipientName,
}: OpenSmsOptions): Promise<OpenSmsResult> {
  const url = buildSmsUrl(phone, message);
  const who = recipientName?.trim() ? ` for ${recipientName.trim()}` : '';

  if (!url) {
    const copied = await copySmsTextToClipboard(message);
    toast.warning(
      copied
        ? `No valid mobile number${who}. SMS message copied to clipboard.`
        : `No valid mobile number${who}.`
    );
    return { ok: false, method: 'invalid' };
  }

  if (isMobileSmsRuntime() && typeof document !== 'undefined') {
    try {
      const link = document.createElement('a');
      link.href = url;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return { ok: true, method: 'sms', url };
    } catch {
      try {
        window.location.href = url;
        return { ok: true, method: 'sms', url };
      } catch {
        const copied = await copySmsTextToClipboard(message);
        toast.warning(
          copied
            ? `Could not launch SMS app${who}. Message copied to clipboard.`
            : `Could not launch SMS app${who}.`
        );
        return { ok: copied, method: copied ? 'clipboard' : 'invalid', url };
      }
    }
  }

  const copied = await copySmsTextToClipboard(message);
  if (copied) {
    const formatted = formatPkPhone(phone);
    toast.info(
      `SMS message copied${who}${formatted ? ` (${formatted})` : ''}. Paste it in your messaging app.`
    );
    return { ok: true, method: 'clipboard', url };
  }

  toast.warning(
    `Could not copy SMS message${who}. Open on a mobile device to send directly.`
  );
  return { ok: false, method: 'clipboard', url };
}
