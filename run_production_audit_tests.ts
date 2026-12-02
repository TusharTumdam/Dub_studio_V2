console.log('=== CHITRAVANI STUDIO PRODUCTION AUDIT & VERIFICATION TESTS ===');

// 1. Test Devanagari Regex `/[\u0900-\u097F]/`
const devanagariRegex = /[\u0900-\u097F]/;

const testStrings = [
  { text: 'नमस्ते', expected: true, desc: 'Hindi Devanagari text' },
  { text: 'Hello', expected: false, desc: 'English-only text' },
  { text: 'Namaste', expected: false, desc: 'Romanized Hinglish text' },
  { text: 'Hello नमस्ते world', expected: true, desc: 'Mixed Hindi-English text' },
  { text: '12345', expected: false, desc: 'Numbers only' },
  { text: '   ', expected: false, desc: 'Whitespace only' }
];

let regexPassed = true;
for (const ts of testStrings) {
  const result = devanagariRegex.test(ts.text);
  const pass = result === ts.expected;
  if (!pass) regexPassed = false;
  console.log(`[REGEX TEST] "${ts.text}" (${ts.desc}) => Result: ${result} (Expected: ${ts.expected}) [${pass ? 'PASS' : 'FAIL'}]`);
}

// 2. Test Export Verification Status Logic (verify-exported-mp4 rules)
function evaluateVerificationStatus(groqApiKey: string, transcript: string) {
  let hindiDetected = false;
  let englishLeakageDetected = false;
  let finalVerificationStatus: 'PASS' | 'FAIL' | 'BLOCKED' = 'BLOCKED';

  if (!groqApiKey || !transcript) {
    finalVerificationStatus = 'BLOCKED';
  } else {
    const devanagariMatches = transcript.match(/[\u0900-\u097F]/g);
    const devanagariCount = devanagariMatches ? devanagariMatches.length : 0;
    hindiDetected = devanagariCount >= 2 && transcript.length >= 4;

    const latinWords = transcript.match(/[a-zA-Z]{3,}/g) || [];
    const commonEnglishWords = ['the', 'and', 'for', 'we', 'star', 'ocean', 'launch', 'countdown', 'sequence', 'victory', 'realized', 'signal', 'coming', 'beneath', 'stop', 'call', 'return'];
    let englishWordHits = 0;
    for (const w of latinWords) {
      if (commonEnglishWords.includes(w.toLowerCase())) {
        englishWordHits++;
      }
    }
    englishLeakageDetected = latinWords.length >= 3 || englishWordHits >= 1;

    if (!hindiDetected) {
      finalVerificationStatus = 'FAIL';
    } else if (englishLeakageDetected) {
      finalVerificationStatus = 'FAIL';
    } else {
      finalVerificationStatus = 'PASS';
    }
  }

  return { finalVerificationStatus, hindiDetected, englishLeakageDetected };
}

const verifyTestCases = [
  {
    name: '1. Missing API Key / No transcript => BLOCKED',
    apiKey: '',
    transcript: '',
    expectedStatus: 'BLOCKED'
  },
  {
    name: '2. Pure Hindi Devanagari transcript => PASS',
    apiKey: 'mock_key',
    transcript: 'तीस सालों तक हम अपने सवालों के जवाब ढूँढते रहे।',
    expectedStatus: 'PASS'
  },
  {
    name: '3. Hindi transcript containing English leakage words => FAIL',
    apiKey: 'mock_key',
    transcript: 'तीस सालों तक we looked to the stars for an answer.',
    expectedStatus: 'FAIL'
  },
  {
    name: '4. English-only transcript => FAIL',
    apiKey: 'mock_key',
    transcript: 'For thirty years we looked to the stars for an answer.',
    expectedStatus: 'FAIL'
  }
];

let verifyPassed = true;
for (const vt of verifyTestCases) {
  const res = evaluateVerificationStatus(vt.apiKey, vt.transcript);
  const pass = res.finalVerificationStatus === vt.expectedStatus;
  if (!pass) verifyPassed = false;
  console.log(`[VERIFY LOGIC TEST] ${vt.name} => Status: ${res.finalVerificationStatus} (Expected: ${vt.expectedStatus}) [${pass ? 'PASS' : 'FAIL'}]`);
}

if (!regexPassed || !verifyPassed) {
  console.error('Some production audit & verification tests failed!');
  process.exit(1);
} else {
  console.log('ALL PRODUCTION AUDIT & VERIFICATION TESTS PASSED SUCCESSFULLY.');
  console.log('AUDIO VERIFIED: NOT TESTED (Maintained as required).');
}
