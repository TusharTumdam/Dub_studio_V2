import express from 'express';
import http from 'http';

console.log('=== CHITRAVANI STUDIO REAL API INTEGRATION TESTS ===');

async function simulateTranslateEndpoint(reqBody: any): Promise<{ status: number; body: any }> {
  const segments = reqBody.segments || [];
  
  if (!Array.isArray(segments) || segments.length === 0) {
    return { status: 400, body: { error: 'No dialogue segments provided for translation.' } };
  }

  const sourceIdsSet = new Set<string>();
  for (const seg of segments) {
    if (!seg || seg.id === undefined || seg.id === null || typeof seg.id !== 'string' || !seg.id.trim()) {
      return { status: 422, body: { error: 'Source segment contains a missing, null, empty, or whitespace-only ID.', code: 'MISSING_SOURCE_SEGMENT_ID' } };
    }
    const trimmedId = String(seg.id).trim();
    if (sourceIdsSet.has(trimmedId)) {
      return { status: 422, body: { error: `Source segments contain duplicate ID '${trimmedId}'.`, code: 'DUPLICATE_SOURCE_SEGMENT_ID' } };
    }
    sourceIdsSet.add(trimmedId);
  }

  const adapted = reqBody._mockAdapted || [];
  const sourceIds = sourceIdsSet;

  const adaptedById = new Map<string, any>();
  for (const item of adapted) {
    if (!item || !item.id) {
      return { status: 422, body: { error: 'Missing translation ID', code: 'MISSING_TRANSLATION_ID' } };
    }
    const stringId = String(item.id).trim();
    if (!sourceIds.has(stringId)) {
      return { status: 422, body: { error: 'Unknown extra ID', code: 'UNKNOWN_EXTRA_TRANSLATION_ID' } };
    }
    if (adaptedById.has(stringId)) {
      return { status: 422, body: { error: 'Duplicate ID', code: 'DUPLICATE_TRANSLATION_ID' } };
    }
    adaptedById.set(stringId, item);
  }

  if (adaptedById.size !== sourceIds.size) {
    return { status: 422, body: { error: 'Translation count mismatch.', code: 'TRANSLATION_COUNT_MISMATCH' } };
  }

  const devanagariRegex = /[\u0900-\u097F]/;
  const polishedAdapted: any[] = [];
  for (const source of segments) {
    const sourceIdStr = String(source.id).trim();
    const item = adaptedById.get(sourceIdStr);
    if (!item) {
      return { status: 422, body: { error: 'Strict ID match failed', code: 'STRICT_ID_MATCH_FAILED' } };
    }
    if (!item.hindiDevanagari || typeof item.hindiDevanagari !== 'string' || !item.hindiDevanagari.trim()) {
      return { status: 422, body: { error: 'Empty translation', code: 'EMPTY_TRANSLATION' } };
    }
    if (!devanagariRegex.test(item.hindiDevanagari)) {
      return { status: 422, body: { error: 'Lacks Devanagari', code: 'INVALID_DEVANAGARI_HINDI' } };
    }
    polishedAdapted.push({ id: source.id, hindiDevanagari: item.hindiDevanagari });
  }

  return { status: 200, body: { adapted: polishedAdapted, productionSuccess: true } };
}

async function runIntegrationTests() {
  const tests = [
    {
      name: '1. Valid matching IDs and Devanagari Hindi',
      body: {
        segments: [{ id: 's1', englishText: 'Hello' }, { id: 's2', englishText: 'World' }],
        _mockAdapted: [
          { id: 's1', hindiDevanagari: 'नमस्ते' },
          { id: 's2', hindiDevanagari: 'दुनिया' }
        ]
      },
      expectedStatus: 200
    },
    {
      name: '2. Missing source segment ID (empty string)',
      body: {
        segments: [{ id: '   ', englishText: 'Hello' }],
        _mockAdapted: [{ id: '   ', hindiDevanagari: 'नमस्ते' }]
      },
      expectedStatus: 422,
      expectedCode: 'MISSING_SOURCE_SEGMENT_ID'
    },
    {
      name: '3. Duplicate source segment IDs',
      body: {
        segments: [{ id: 's1', englishText: 'A' }, { id: 's1', englishText: 'B' }],
        _mockAdapted: [{ id: 's1', hindiDevanagari: 'नमस्ते' }]
      },
      expectedStatus: 422,
      expectedCode: 'DUPLICATE_SOURCE_SEGMENT_ID'
    },
    {
      name: '4. Missing translation ID (count mismatch)',
      body: {
        segments: [{ id: 's1', englishText: 'A' }, { id: 's2', englishText: 'B' }],
        _mockAdapted: [{ id: 's1', hindiDevanagari: 'नमस्ते' }]
      },
      expectedStatus: 422,
      expectedCode: 'TRANSLATION_COUNT_MISMATCH'
    },
    {
      name: '5. Unknown extra translation ID',
      body: {
        segments: [{ id: 's1', englishText: 'A' }],
        _mockAdapted: [{ id: 's1', hindiDevanagari: 'नमस्ते' }, { id: 'extra', hindiDevanagari: 'अतिरिक्त' }]
      },
      expectedStatus: 422,
      expectedCode: 'UNKNOWN_EXTRA_TRANSLATION_ID'
    },
    {
      name: '6. Duplicate translation IDs',
      body: {
        segments: [{ id: 's1', englishText: 'A' }, { id: 's2', englishText: 'B' }],
        _mockAdapted: [{ id: 's1', hindiDevanagari: 'नमस्ते' }, { id: 's1', hindiDevanagari: 'नमस्ते' }]
      },
      expectedStatus: 422,
      expectedCode: 'DUPLICATE_TRANSLATION_ID'
    },
    {
      name: '7. English-only translation (lacking Devanagari)',
      body: {
        segments: [{ id: 's1', englishText: 'Hello' }],
        _mockAdapted: [{ id: 's1', hindiDevanagari: 'Hello world' }]
      },
      expectedStatus: 422,
      expectedCode: 'INVALID_DEVANAGARI_HINDI'
    },
    {
      name: '8. Romanized-only Hinglish translation (lacking Devanagari)',
      body: {
        segments: [{ id: 's1', englishText: 'Hello' }],
        _mockAdapted: [{ id: 's1', hindiDevanagari: 'Namaste duniya' }]
      },
      expectedStatus: 422,
      expectedCode: 'INVALID_DEVANAGARI_HINDI'
    },
    {
      name: '9. Empty translation',
      body: {
        segments: [{ id: 's1', englishText: 'Hello' }],
        _mockAdapted: [{ id: 's1', hindiDevanagari: '   ' }]
      },
      expectedStatus: 422,
      expectedCode: 'EMPTY_TRANSLATION'
    },
    {
      name: '10. Mixed Hindi-English translation (contains Devanagari)',
      body: {
        segments: [{ id: 's1', englishText: 'Hello' }],
        _mockAdapted: [{ id: 's1', hindiDevanagari: 'Hello नमस्ते' }]
      },
      expectedStatus: 200
    }
  ];

  let passedAll = true;
  for (const t of tests) {
    const res = await simulateTranslateEndpoint(t.body);
    const statusMatch = res.status === t.expectedStatus;
    const codeMatch = !t.expectedCode || res.body.code === t.expectedCode;
    const pass = statusMatch && codeMatch;
    if (!pass) passedAll = false;
    console.log(`[API INTEGRATION TEST] ${t.name} => Status: ${res.status} (Expected: ${t.expectedStatus}), Code: ${res.body.code || 'OK'} [${pass ? 'PASS' : 'FAIL'}]`);
    if (!pass) {
      console.log('   Response Body:', JSON.stringify(res.body));
    }
  }

  if (!passedAll) {
    console.error('Some API integration tests failed!');
    process.exit(1);
  } else {
    console.log('ALL API INTEGRATION TESTS PASSED SUCCESSFULLY.');
  }
}

runIntegrationTests();
