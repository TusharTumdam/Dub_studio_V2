import { execSync } from 'child_process';
import express from 'express';
import http from 'http';

// We test the translation validation logic by invoking the express app or testing the validation rules directly
console.log('=== CHITRAVANI STUDIO TRANSLATION VALIDATION HARDENING TESTS ===');

// Test helper to simulate validation logic
function validateTranslationResponse(segments: any[], adapted: any[]) {
  const sourceIds = new Set(segments.map((s: any) => String(s.id).trim()));
  if (!Array.isArray(adapted)) {
    return { status: 422, code: 'TRANSLATION_NOT_ARRAY' };
  }
  if (adapted.length !== sourceIds.size) {
    return { status: 422, code: 'TRANSLATION_COUNT_MISMATCH' };
  }

  const adaptedById = new Map<string, any>();
  for (const item of adapted) {
    if (!item || !item.id) {
      return { status: 422, code: 'MISSING_TRANSLATION_ID' };
    }
    const stringId = String(item.id).trim();
    if (!sourceIds.has(stringId)) {
      return { status: 422, code: 'UNKNOWN_EXTRA_TRANSLATION_ID' };
    }
    if (adaptedById.has(stringId)) {
      return { status: 422, code: 'DUPLICATE_TRANSLATION_ID' };
    }
    adaptedById.set(stringId, item);
  }

  const devanagariRegex = /[\u0900-\u097F]/;
  for (const source of segments) {
    const sourceIdStr = String(source.id).trim();
    const item = adaptedById.get(sourceIdStr);
    if (!item) {
      return { status: 422, code: 'STRICT_ID_MATCH_FAILED' };
    }
    if (!item.hindiDevanagari || typeof item.hindiDevanagari !== 'string' || !item.hindiDevanagari.trim()) {
      return { status: 422, code: 'EMPTY_TRANSLATION' };
    }
    if (!devanagariRegex.test(item.hindiDevanagari)) {
      return { status: 422, code: 'INVALID_DEVANAGARI_HINDI' };
    }
  }

  return { status: 200, code: 'SUCCESS' };
}

const sampleSegments = [
  { id: 's1', englishText: 'Hello world' },
  { id: 's2', englishText: 'Prepare launch' }
];

// Test Cases
const testCases = [
  {
    name: '1. Valid matching IDs and Devanagari Hindi',
    adapted: [
      { id: 's1', hindiDevanagari: 'नमस्ते दुनिया' },
      { id: 's2', hindiDevanagari: 'लॉन्च की तैयारी करो' }
    ],
    expectedCode: 'SUCCESS'
  },
  {
    name: '2. Missing IDs (count mismatch)',
    adapted: [
      { id: 's1', hindiDevanagari: 'नमस्ते दुनिया' }
    ],
    expectedCode: 'TRANSLATION_COUNT_MISMATCH'
  },
  {
    name: '3. Duplicate IDs',
    adapted: [
      { id: 's1', hindiDevanagari: 'नमस्ते दुनिया' },
      { id: 's1', hindiDevanagari: 'डुप्लीकेट आईडी' }
    ],
    expectedCode: 'DUPLICATE_TRANSLATION_ID'
  },
  {
    name: '4. Unknown extra IDs',
    adapted: [
      { id: 's1', hindiDevanagari: 'नमस्ते दुनिया' },
      { id: 'unknown_id', hindiDevanagari: 'अतिरिक्त आईडी' }
    ],
    expectedCode: 'UNKNOWN_EXTRA_TRANSLATION_ID'
  },
  {
    name: '5. English-only translation (lacking Devanagari)',
    adapted: [
      { id: 's1', hindiDevanagari: 'Hello world' },
      { id: 's2', hindiDevanagari: 'Prepare launch' }
    ],
    expectedCode: 'INVALID_DEVANAGARI_HINDI'
  },
  {
    name: '6. Romanized Hinglish-only translation (lacking Devanagari)',
    adapted: [
      { id: 's1', hindiDevanagari: 'Namaste duniya' },
      { id: 's2', hindiDevanagari: 'Launch ki taiyari karo' }
    ],
    expectedCode: 'INVALID_DEVANAGARI_HINDI'
  },
  {
    name: '7. Empty translation',
    adapted: [
      { id: 's1', hindiDevanagari: '' },
      { id: 's2', hindiDevanagari: 'लॉन्च' }
    ],
    expectedCode: 'EMPTY_TRANSLATION'
  },
  {
    name: '8. Mixed Hindi-English translation (contains valid Devanagari)',
    adapted: [
      { id: 's1', hindiDevanagari: 'Hello नमस्ते world' },
      { id: 's2', hindiDevanagari: 'Prepare लॉन्च' }
    ],
    expectedCode: 'SUCCESS'
  }
];

let allPassed = true;
for (const tc of testCases) {
  const res = validateTranslationResponse(sampleSegments, tc.adapted);
  const passed = res.code === tc.expectedCode;
  if (!passed) allPassed = false;
  console.log(`[TEST] ${tc.name} => Result: ${res.code} (Expected: ${tc.expectedCode}) [${passed ? 'PASS' : 'FAIL'}]`);
}

if (!allPassed) {
  console.error('Some translation validation tests failed!');
  process.exit(1);
} else {
  console.log('ALL TRANSLATION VALIDATION TESTS PASSED SUCCESSFULLY.');
}
