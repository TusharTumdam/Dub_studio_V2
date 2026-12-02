import http from 'http';
import { app } from './server';

console.log('=== CHITRAVANI STUDIO REAL HTTP INTEGRATION TESTS ===');

const originalFetch = global.fetch;

process.env.NODE_ENV = 'test';
process.env.GROQ_API_KEY = 'test_groq_key_mock';

async function runRealHttpIntegrationTests() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address() as import('net').AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const tests = [
    {
      name: '1. Valid matching IDs',
      payload: {
        segments: [{ id: 's1', englishText: 'Hello' }, { id: 's2', englishText: 'World' }]
      },
      mockGroqResponse: {
        choices: [{ message: { content: JSON.stringify([
          { id: 's1', hindiDevanagari: 'नमस्ते', hinglishRoman: 'Namaste' },
          { id: 's2', hindiDevanagari: 'दुनिया', hinglishRoman: 'Duniya' }
        ]) } }]
      },
      expectedStatus: 200,
      expectedCode: 'OK'
    },
    {
      name: '2. Missing source ID (undefined/null)',
      payload: {
        segments: [{ englishText: 'Hello' }]
      },
      expectedStatus: 422,
      expectedCode: 'MISSING_SOURCE_SEGMENT_ID'
    },
    {
      name: '3. Whitespace-only source ID',
      payload: {
        segments: [{ id: '   ', englishText: 'Hello' }]
      },
      expectedStatus: 422,
      expectedCode: 'MISSING_SOURCE_SEGMENT_ID'
    },
    {
      name: '4. Duplicate source IDs',
      payload: {
        segments: [{ id: 's1', englishText: 'A' }, { id: 's1', englishText: 'B' }]
      },
      expectedStatus: 422,
      expectedCode: 'DUPLICATE_SOURCE_SEGMENT_ID'
    },
    {
      name: '5. Missing translation IDs (count mismatch)',
      payload: {
        segments: [{ id: 's1', englishText: 'A' }, { id: 's2', englishText: 'B' }]
      },
      mockGroqResponse: {
        choices: [{ message: { content: JSON.stringify([
          { id: 's1', hindiDevanagari: 'नमस्ते' }
        ]) } }]
      },
      expectedStatus: 422,
      expectedCode: 'TRANSLATION_COUNT_MISMATCH'
    },
    {
      name: '6. Unknown extra translation IDs',
      payload: {
        segments: [{ id: 's1', englishText: 'A' }]
      },
      mockGroqResponse: {
        choices: [{ message: { content: JSON.stringify([
          { id: 's1', hindiDevanagari: 'नमस्ते' },
          { id: 'extra', hindiDevanagari: 'अतिरिक्त' }
        ]) } }]
      },
      expectedStatus: 422,
      expectedCode: 'UNKNOWN_EXTRA_TRANSLATION_ID'
    },
    {
      name: '7. Duplicate translation IDs',
      payload: {
        segments: [{ id: 's1', englishText: 'A' }, { id: 's2', englishText: 'B' }]
      },
      mockGroqResponse: {
        choices: [{ message: { content: JSON.stringify([
          { id: 's1', hindiDevanagari: 'नमस्ते' },
          { id: 's1', hindiDevanagari: 'नमस्ते' }
        ]) } }]
      },
      expectedStatus: 422,
      expectedCode: 'DUPLICATE_TRANSLATION_ID'
    },
    {
      name: '8. English-only translation (lacking Devanagari)',
      payload: {
        segments: [{ id: 's1', englishText: 'Hello' }]
      },
      mockGroqResponse: {
        choices: [{ message: { content: JSON.stringify([
          { id: 's1', hindiDevanagari: 'Hello world' }
        ]) } }]
      },
      expectedStatus: 422,
      expectedCode: 'INVALID_DEVANAGARI_HINDI'
    },
    {
      name: '9. Romanized-only Hinglish (lacking Devanagari)',
      payload: {
        segments: [{ id: 's1', englishText: 'Hello' }]
      },
      mockGroqResponse: {
        choices: [{ message: { content: JSON.stringify([
          { id: 's1', hindiDevanagari: 'Namaste duniya' }
        ]) } }]
      },
      expectedStatus: 422,
      expectedCode: 'INVALID_DEVANAGARI_HINDI'
    },
    {
      name: '10. Empty translation',
      payload: {
        segments: [{ id: 's1', englishText: 'Hello' }]
      },
      mockGroqResponse: {
        choices: [{ message: { content: JSON.stringify([
          { id: 's1', hindiDevanagari: '   ' }
        ]) } }]
      },
      expectedStatus: 422,
      expectedCode: 'EMPTY_TRANSLATION'
    },
    {
      name: '11. Mixed Hindi-English translation (contains Devanagari)',
      payload: {
        segments: [{ id: 's1', englishText: 'Hello' }]
      },
      mockGroqResponse: {
        choices: [{ message: { content: JSON.stringify([
          { id: 's1', hindiDevanagari: 'Hello नमस्ते' }
        ]) } }]
      },
      expectedStatus: 200,
      expectedCode: 'OK'
    }
  ];

  let allPassed = true;

  for (const t of tests) {
    global.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('api.groq.com')) {
        return new Response(JSON.stringify(t.mockGroqResponse || { choices: [{ message: { content: '[]' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    };

    const res = await fetch(`${baseUrl}/api/dubbing/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(t.payload),
    });

    const data = await res.json() as any;
    const statusMatch = res.status === t.expectedStatus;
    const codeMatch = t.expectedCode === 'OK' ? res.status === 200 : data.code === t.expectedCode;
    const pass = statusMatch && codeMatch;

    if (!pass) allPassed = false;

    console.log(`[HTTP INTEGRATION TEST] ${t.name} => Status: ${res.status} (Expected: ${t.expectedStatus}), Code: ${data.code || 'OK'} [${pass ? 'PASS' : 'FAIL'}]`);
    if (!pass) {
      console.log('   Response Body:', JSON.stringify(data));
    }
  }

  global.fetch = originalFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));

  if (!allPassed) {
    console.error('Some real HTTP integration tests failed!');
    process.exit(1);
  } else {
    console.log('ALL REAL HTTP INTEGRATION TESTS PASSED SUCCESSFULLY.');
    process.exit(0);
  }
}

runRealHttpIntegrationTests();
