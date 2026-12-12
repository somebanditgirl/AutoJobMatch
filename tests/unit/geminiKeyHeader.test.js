import { afterEach, describe, expect, it, vi } from 'vitest';
import { callAI, listProviderModels } from '../../aiService.js';

// AGENTS Hard Rule 7: API keys never go in a URL. Gemini used to take the key
// as a ?key= query parameter; it now goes in the x-goog-api-key header.

const KEY = 'AIza-TEST-KEY-123';

function stubFetch(body) {
  const fetchMock = vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Gemini API key placement', () => {
  it('sends the key in a header, not the URL, when listing models', async () => {
    const fetchMock = stubFetch({
      models: [{ name: 'models/gemini-2.5-flash', displayName: 'Flash', supportedGenerationMethods: ['generateContent'] }],
    });
    await listProviderModels('gemini', KEY);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).not.toContain(KEY);
    expect(String(url)).not.toContain('key=');
    expect(init.headers['x-goog-api-key']).toBe(KEY);
  });

  it('sends the key in a header, not the URL, when generating', async () => {
    const fetchMock = stubFetch({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
    await callAI('gemini', KEY, [{ role: 'user', content: 'hi' }], { model: 'gemini-2.5-flash', temperature: 0, maxTokens: 10 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(init.headers['x-goog-api-key']).toBe(KEY);
    expect(JSON.stringify(init.body)).not.toContain(KEY);
  });
});
