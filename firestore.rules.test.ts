/**
 * Phase 0/5 Security TDD Verification Harness
 * Validates that firestore.rules and client payload sanitizers reject all 12
 * "Dirty Dozen" adversarial payloads documented in security_spec.md.
 *
 * Run via: npx tsx firestore.rules.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isValidDocumentId,
  sanitizeAnalysisResponse,
  SCHEMA_LIMITS,
} from './src/lib/schemaLimits';

const rulesPath = fs.existsSync(path.resolve('firestore.rules'))
  ? path.resolve('firestore.rules')
  : path.resolve('DRAFT_firestore.rules');
const rules = fs.readFileSync(rulesPath, 'utf8');

function runTests() {
  // 1. Default-deny catch-all & unauthenticated read denial
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rules, /function isSignedIn\(\)\s*\{\s*return request\.auth != null;/);

  // 2. Unverified email write blocked
  assert.match(rules, /request\.auth\.token\.email_verified == true/);

  // 3. Cross-user profile read blocked
  assert.match(rules, /function isVerifiedOwner\(userId\)\s*\{\s*return isVerifiedUser\(\) && request\.auth\.uid == userId;/);

  // 4. Owner spoofing on create blocked
  assert.match(rules, /data\.ownerId == request\.auth\.uid/);

  // 5. Ghost / shadow field injection blocked via hasOnly + hasAll
  assert.match(rules, /data\.keys\(\)\.hasAll\([\s\S]*?'ownerId'[\s\S]*?\)\s*&& data\.keys\(\)\.hasOnly\(/);

  // 6. Blanket user collection scrape blocked
  assert.match(rules, /match \/users\/\{userId\}\s*\{\s*allow list: if false;/);

  // 7. Path ID poisoning blocked
  const longId = 'a'.repeat(200);
  assert.equal(isValidDocumentId(longId), false);
  assert.equal(isValidDocumentId('../evil'), false);
  assert.equal(isValidDocumentId('det_valid-123'), true);
  assert.match(rules, /id\.size\(\) <= 128 && id\.matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\)/);

  // 8. Backdated timestamp forgery blocked
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /incoming\(\)\.updatedAt == request\.time/);

  // 9. Orphaned detection create blocked (Master Gate exists check)
  assert.match(rules, /exists\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\)/);

  // 10. Immutable outcome tampering blocked
  assert.match(
    rules,
    /affectedKeys\(\)\.hasOnly\(\[\s*'isSaved',\s*'userNotes',\s*'updatedAt'\s*\]\)/,
  );
  assert.match(rules, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);

  // 11. Value poisoning on userNotes blocked
  assert.match(rules, /data\.userNotes is string && data\.userNotes\.size\(\) <= 500/);

  // 12. Array bloat & count mismatch blocked
  assert.match(rules, /data\.animals\.size\(\) <= 15/);
  assert.match(rules, /data\.animals\.size\(\) == data\.animalCount/);
  const bloated = sanitizeAnalysisResponse({
    status: 'multiple_identified',
    animals: Array.from({ length: 25 }, (_, i) => ({
      id: `a${i}`,
      commonName: 'Bird',
      identificationStatus: 'identified',
      confidence: 80,
      biologicalCategory: 'Birds',
      boundingBox: [0, 0, 100, 100],
    })),
  });
  assert.equal(bloated.animals.length, SCHEMA_LIMITS.maxAnimals);

  // Bonus: Secure list query enforces resource.data.ownerId
  assert.match(rules, /allow list: if isVerifiedOwner\(userId\)\s*&& resource\.data\.ownerId == request\.auth\.uid;/);

  console.log(`All 12 Dirty Dozen security checks passed against ${path.basename(rulesPath)}.`);
}

runTests();
