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

  const mimeType = match[1];
  const base64Data = match[2];

  const prompt = [
    `You are an academic assistant for Brainiacs Learning School (BLS).`,
    `Read this uploaded homework image carefully and extract clear, accurate homework instructions for parents in plain text.`,
    `Subject: ${input.subject || 'General'}`,
    `Class: ${input.className || 'Assigned Class'}`,
    input.title ? `Title: ${input.title}` : '',
    input.teacherNotes ? `Teacher Notes: ${input.teacherNotes}` : '',
    `Format cleanly in 2-5 short bullet/numbered lines covering: (1) Topic/Chapter, (2) Exact Questions/Reading/Writing Tasks, (3) Notebook/Page numbers if visible. Keep output concise, accurate, and plain text (no markdown headers).`,
  ]
    .filter(Boolean)
    .join('\n');

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: mimeType,
                data: base64Data,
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
