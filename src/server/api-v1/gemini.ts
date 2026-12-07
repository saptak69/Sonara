/**
 * Minimal Gemini REST client (plain fetch, no SDK). The key comes from the server environment only,
 * travels in the `x-goog-api-key` header (never in the URL), and is never logged: errors carry the
 * HTTP status and nothing else.
 */

export type GeminiClient = { generateJson(prompt: string, signal: AbortSignal): Promise<unknown> };

export const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const MODEL_NAME = /^[A-Za-z0-9._-]{1,60}$/;

export class GeminiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "GeminiError";
    this.status = status;
  }
}

/** A client, or null when GEMINI_API_KEY is missing/blank (the whole AI layer then stays off). */
export function createGeminiClient(
  env: { GEMINI_API_KEY?: string; GEMINI_MODEL?: string },
  fetchImpl: typeof fetch = fetch,
): GeminiClient | null {
  const key = env.GEMINI_API_KEY?.trim();
  if (!key) return null;
  const requested = env.GEMINI_MODEL?.trim();
  const model = requested && MODEL_NAME.test(requested) ? requested : DEFAULT_GEMINI_MODEL;
  return {
    async generateJson(prompt, signal) {
      let res: Response;
      try {
        res = await fetchImpl(`${ENDPOINT}/${model}:generateContent`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.7, maxOutputTokens: 600 },
          }),
          signal,
        });
      } catch (e) {
        throw new GeminiError(signal.aborted ? "gemini timeout" : `gemini network error (${e instanceof Error ? e.name : "unknown"})`);
      }
      if (!res.ok) throw new GeminiError(`gemini http ${res.status}`, res.status);
      const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (typeof text !== "string") throw new GeminiError("gemini empty response");
      return text; // the raw model text: taste-ai.ts parses and validates it strictly
    },
  };
}
