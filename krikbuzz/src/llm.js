// One OpenAI-compatible client covers Gemini, Groq and OpenRouter. With no key, every
// caller falls back to deterministic logic, so the app runs fully without an LLM.
const env = process.env;
const PROVIDERS = [
  ['GEMINI_API_KEY', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-3.5-flash-lite'],
  ['GROQ_API_KEY', 'https://api.groq.com/openai/v1', 'openai/gpt-oss-20b'],
  ['OPENROUTER_API_KEY', 'https://openrouter.ai/api/v1', 'openai/gpt-oss-20b'],
];
const found = PROVIDERS.find(([k]) => env[k]);
const apiKey = env.LLM_API_KEY || (found && env[found[0]]) || '';
const baseUrl = env.LLM_BASE_URL || found?.[1] || '';
const model = env.LLM_MODEL || found?.[2] || '';

export const llmEnabled = Boolean(baseUrl && model);
let pausedUntil = 0;

/** Returns the reply text, or null on any failure. Never throws. */
export async function complete(system, user, { timeoutMs = 4000, maxTokens = 600 } = {}) {
  if (!llmEnabled || Date.now() < pausedUntil) return null;
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify({
        model, max_tokens: maxTokens, temperature: 0.4,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 429) pausedUntil = Date.now() + 30_000;
    if (!res.ok) { console.warn('llm: HTTP', res.status); return null; }
    return (await res.json()).choices?.[0]?.message?.content?.trim() || null;
  } catch (e) {
    console.warn('llm:', e.message);
    return null;
  }
}

export function parseJson(text) {
  try { return JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0]); } catch { return null; }
}

/** True when every number in `text` also appears in `source`. */
export function numbersGrounded(text, source) {
  const allowed = new Set(String(source).match(/\d+(\.\d+)?/g) || []);
  return (String(text).match(/\d+(\.\d+)?/g) || []).every((n) => allowed.has(n));
}
