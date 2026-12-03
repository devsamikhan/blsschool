const GEMINI_STORAGE_KEY = 'bls_gemini_api_key';

export function getConfiguredGeminiApiKey(): string {
  const envKey = import.meta.env.VITE_GEMINI_API_KEY || '';
  if (typeof window === 'undefined') return envKey;
  return (window.localStorage.getItem(GEMINI_STORAGE_KEY) || envKey || '').trim();
}

export function setConfiguredGeminiApiKey(key: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = key.trim();
  if (trimmed) {
    window.localStorage.setItem(GEMINI_STORAGE_KEY, trimmed);
  } else {
    window.localStorage.removeItem(GEMINI_STORAGE_KEY);
  }
}

/**
 * Redacts PII (CNICs, Pakistani/international phone numbers, emails, and student RegNos)
 * before sending any text to external AI providers.
 */
export function maskPiiForExternalAi(text: string): string {
  if (!text) return '';

  return text
    // Pakistani CNIC (with or without dashes/spaces)
    .replace(/\b\d{5}[-\s]?\d{7}[-\s]?\d\b/g, '[REDACTED_CNIC]')
    // Email addresses
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    // Pakistani mobile & international phone numbers
    .replace(/(?:\+92|0092)[-\s]?\d{2,3}[-\s]?\d{7,8}\b/g, '[REDACTED_PHONE]')
    .replace(/\b03\d{2}[-\s]?\d{7}\b/g, '[REDACTED_PHONE]')
    .replace(/(?:\+|00)\d{1,3}[-\s.]?\(?\d{1,4}\)?(?:[-\s.]?\d{2,5}){2,4}\b/g, '[REDACTED_PHONE]')
    // Institutional / Student Registration Numbers & IDs
    .replace(/\b(?:BLS|STD|STU|REG|TCH|EMP|ADM|USR)-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/gi, '[REDACTED_REGNO]')
    .replace(
      /\b(?:Reg(?:istration)?\s*(?:No\.?|Number|#)|Roll\s*(?:No\.?|Number|#)|Student\s*ID)\s*[:#-]?\s*[A-Z0-9-]{2,20}\b/gi,
      '[REDACTED_REGNO]'
    );
}

/**
 * Strips EXIF/GPS metadata from an uploaded image data URL by re-encoding through an HTML canvas
 * when running in a browser DOM environment.
 */
async function stripImageExifMetadata(
  dataUrl: string,
  mimeType: string,
  base64Data: string
): Promise<{ mimeType: string; base64Data: string }> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { mimeType, base64Data };
  }

  return new Promise((resolve) => {
    const img = new Image();
    const fallback = () => resolve({ mimeType, base64Data });

    img.onload = () => {
      try {
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;
        if (!width || !height) {
          fallback();
          return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          fallback();
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        const targetMime =
          mimeType === 'image/png' || mimeType === 'image/webp' ? mimeType : 'image/jpeg';
        const cleanDataUrl = canvas.toDataURL(targetMime, 0.92);
        const match = cleanDataUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (match) {
          resolve({ mimeType: match[1], base64Data: match[2] });
        } else {
          fallback();
        }
      } catch {
        fallback();
      }
    };

    img.onerror = fallback;
    img.src = dataUrl;
  });
}

export interface GeminiHomeworkSummaryInput {
  imageDataUrl: string;
  subject: string;
  className: string;
  title?: string;
  teacherNotes?: string;
}

export interface GeminiHomeworkSummaryResult {
  summary: string;
  usedGemini: boolean;
  model?: string;
  reason?: string;
}

/**
 * Uses Google Gemini Vision (gemini-2.5-flash) to read an uploaded homework image/photo
 * and extract a clear text summary for Principal review and Parent Home Diary delivery.
 */
export async function summarizeHomeworkImageWithGemini(
  input: GeminiHomeworkSummaryInput
): Promise<GeminiHomeworkSummaryResult> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    return {
      summary: '',
      usedGemini: false,
      reason: 'Gemini API key is not configured. Enter your Gemini API key or write the text summary manually.',
    };
  }

  const match = input.imageDataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    return {
      summary: '',
      usedGemini: false,
      reason: 'Unsupported image format. Please upload a PNG, JPG, or WEBP picture.',
    };
  }

  const sanitizedImage = await stripImageExifMetadata(input.imageDataUrl, match[1], match[2]);
  const safeSubject = maskPiiForExternalAi(input.subject || 'General');
  const safeClassName = maskPiiForExternalAi(input.className || 'Assigned Class');
  const safeTitle = input.title ? maskPiiForExternalAi(input.title) : '';
  const safeNotes = input.teacherNotes ? maskPiiForExternalAi(input.teacherNotes) : '';

  const prompt = [
    `You are an academic assistant for Brainiacs Learning School (BLS).`,
    `Read this uploaded homework image carefully and extract clear, accurate homework instructions for parents in plain text.`,
    `Subject: ${safeSubject}`,
    `Class: ${safeClassName}`,
    safeTitle ? `Title: ${safeTitle}` : '',
    safeNotes ? `Teacher Notes: ${safeNotes}` : '',
    `Format cleanly in 2-5 short bullet/numbered lines covering: (1) Topic/Chapter, (2) Exact Questions/Reading/Writing Tasks, (3) Notebook/Page numbers if visible. Keep output concise, accurate, and plain text (no markdown headers).`,
  ]
    .filter(Boolean)
    .join('\n');

  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: sanitizedImage.mimeType,
                data: sanitizedImage.base64Data,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 450,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 180)}`);
  }

  const json = await res.json();
  const extracted =
    json?.candidates?.[0]?.content?.parts
      ?.map((p: { text?: string }) => p.text || '')
      .join('\n')
      .trim() || '';

  return {
    summary: extracted,
    usedGemini: true,
    model: 'gemini-2.5-flash',
  };
}
