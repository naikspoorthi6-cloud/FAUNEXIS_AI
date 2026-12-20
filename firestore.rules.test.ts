/**
 * Security Verification Harness
 * Validates that firestore.rules and client payload sanitizers reject all
 * adversarial payloads documented in security_spec.md, including sighting
 * moderation and sensitive wildlife location obfuscation.
 *
 * Run via: npx tsx firestore.rules.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isSafeDetectionPhotoUrl,
  isSafeHttpsUrl,
  isSafeSightingPhotoUrl,
  isValidDocumentId,
  isValidIsoDate,
  isValidSightingPhotoFileId,
  obfuscateCoordinates,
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
  assert.match(
    rules,
    /function isVerifiedOwner\(userId\)\s*\{\s*return isVerifiedUser\(\) && request\.auth\.uid == userId;/,
  );

  // 4. Owner spoofing on create blocked
  assert.match(rules, /data\.ownerId == request\.auth\.uid/);

  // 5. Ghost / shadow field injection blocked via hasOnly + hasAll
  assert.match(rules, /data\.keys\(\)\.hasAll\([\s\S]*?'ownerId'[\s\S]*?\)\s*&& data\.keys\(\)\.hasOnly\(/);

  // 6. Blanket user collection scrape blocked
  assert.match(rules, /match \/users\/\{userId\}\s*\{\s*allow list: if false;/);

  // 7. Path ID poisoning blocked
  assert.equal(isValidDocumentId('a'.repeat(200)), false);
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

  // 13. Self-approval on sighting create blocked
  assert.match(rules, /incoming\(\)\.moderationStatus == 'pending'/);
  assert.match(rules, /incoming\(\)\.reviewedBy == null/);

  // 14. Non-admin sighting moderation blocked
  assert.match(rules, /isAdmin\(\)\s*&& incoming\(\)\.reviewedBy == request\.auth\.uid/);

  // 15. Sighting list enforces approved / owner / admin filter
  assert.match(
    rules,
    /match \/sightings\/\{sightingId\}\s*\{\s*allow list: if resource\.data\.moderationStatus == 'approved'/,
  );

  // 16. Endangered / sensitive location obfuscation enforced in rules and helper
  assert.match(
    rules,
    /!\(data\.conservationStatus in \['EW', 'CR', 'EN', 'VU', 'NT'\]\) \|\| data\.isSensitive == true/,
  );
  assert.match(
    rules,
    /!data\.isSensitive \|\| \(data\.locationObfuscated == true && data\.uncertaintyRadiusKm >= 10\)/,
  );

  const sensitiveLoc = obfuscateCoordinates(11.6664123, 76.6291823, true);
  assert.equal(sensitiveLoc.locationObfuscated, true);
  assert.equal(sensitiveLoc.uncertaintyRadiusKm, SCHEMA_LIMITS.sensitiveUncertaintyKm);
  assert.ok(sensitiveLoc.publicLat >= -85 && sensitiveLoc.publicLat <= 85);
  assert.ok(sensitiveLoc.publicLng >= -180 && sensitiveLoc.publicLng <= 180);

  const standardLoc = obfuscateCoordinates(11.6664123, 76.6291823, false);
  assert.equal(standardLoc.locationObfuscated, false);
  assert.equal(standardLoc.publicLat, 11.67);
  assert.equal(standardLoc.publicLng, 76.63);

  // 17. Isolated private location subdoc is never listable and restricted to owner/admin
  assert.match(rules, /match \/private\/\{docId\}\s*\{\s*allow list: if false;/);
  assert.match(rules, /docId == 'location'/);

  // 18. Admin collection cannot be written from client
  assert.match(
    rules,
    /match \/admins\/\{adminId\}[\s\S]*?allow list, create, update, delete: if false;/,
  );

  // URL & date validation helpers
  assert.equal(isSafeHttpsUrl('https://firebasestorage.googleapis.com/v0/b/x/o/y'), true);
  assert.equal(isSafeHttpsUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpsUrl('data:image/png;base64,abc'), false);
  assert.equal(isValidIsoDate('2026-12-17'), true);
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('not-a-date'), false);

  // 19. Sighting photoUrl bound to Firebase Storage bucket, owner UID, and sighting ID
  assert.match(rules, /function isValidSightingPhotoUrl\(url\)/);
  assert.match(rules, /function isBoundSightingPhotoUrl\(url, ownerUid, sightingId\)/);
  assert.match(
    rules,
    /incoming\(\)\.photoUrl == null \|\| isBoundSightingPhotoUrl\(incoming\(\)\.photoUrl, request\.auth\.uid, sightingId\)/,
  );
  const validPhotoUrl =
    'https://firebasestorage.googleapis.com/v0/b/confident-monolith-9f6vf.firebasestorage.app/o/sightings%2Falice_1%2Fsgt_abc123.jpg?alt=media&token=1234-5678';
  assert.equal(isSafeSightingPhotoUrl(validPhotoUrl, 'alice_1', 'sgt_abc123'), true);
  assert.equal(isSafeSightingPhotoUrl(validPhotoUrl, 'bob_2', 'sgt_abc123'), false);
  assert.equal(isSafeSightingPhotoUrl(validPhotoUrl, 'alice_1', 'sgt_other'), false);
  assert.equal(isSafeSightingPhotoUrl('https://evil.example/a.jpg', 'alice_1', 'sgt_abc123'), false);
  assert.equal(
    isSafeSightingPhotoUrl(
      'https://firebasestorage.googleapis.com/v0/b/confident-monolith-9f6vf.firebasestorage.app/o/sightings%2Falice_1%2Fsgt_abc123.evil.jpg?alt=media',
      'alice_1',
      'sgt_abc123',
    ),
    false,
  );
  assert.equal(
    isSafeSightingPhotoUrl(
      'https://firebasestorage.googleapis.com/v0/b/other-project.firebasestorage.app/o/sightings%2Falice_1%2Fsgt_abc123.jpg?alt=media',
      'alice_1',
      'sgt_abc123',
    ),
    false,
  );

  // 20. Pending sighting updates allow photoUrl retry; approved attach requires photoUrl == null & re-queues pending
  assert.match(rules, /existing\(\)\.moderationStatus == 'approved'\s*&& existing\(\)\.photoUrl == null\s*&& incoming\(\)\.photoUrl != null/);

  // 21. Firebase Storage rules exist, default-deny, block list, and enforce verified owner + image type + size <= 5MB
  const storageRulesPath = path.resolve('storage.rules');
  assert.equal(fs.existsSync(storageRulesPath), true, 'storage.rules must exist');
  const storageRules = fs.readFileSync(storageRulesPath, 'utf8');
  assert.match(storageRules, /service firebase\.storage/);
  assert.match(storageRules, /match \/\{allPaths=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(storageRules, /allow list: if false;/);
  assert.match(storageRules, /request\.auth\.token\.email_verified == true/);
  assert.match(storageRules, /request\.resource\.size <= 5 \* 1024 \* 1024/);
  assert.match(storageRules, /request\.resource\.contentType\.matches\('\^image\/\(jpeg\|png\|webp\)\$'\)/);
  // Ensure storage.rules never calls firestore.get/exists (unsupported on named Firestore databases)
  assert.equal(/firestore\.(get|exists)\(/.test(storageRules), false);

  // 22. ImageKit URLs are bound to owner UID and sighting ID; foreign/blob/data URLs rejected
  const validIkUrl =
    'https://ik.imagekit.io/demo123/faunexis/sightings/alice_1/sgt_abc123_x9K2m.jpg?updatedAt=12345';
  assert.equal(isSafeSightingPhotoUrl(validIkUrl, 'alice_1', 'sgt_abc123'), true);
  assert.equal(isSafeSightingPhotoUrl(validIkUrl, 'bob_2', 'sgt_abc123'), false);
  assert.equal(isSafeSightingPhotoUrl(validIkUrl, 'alice_1', 'sgt_other'), false);
  assert.equal(isSafeSightingPhotoUrl('blob:https://example.com/123', 'alice_1', 'sgt_abc123'), false);
  assert.equal(isSafeSightingPhotoUrl('data:image/jpeg;base64,abc', 'alice_1', 'sgt_abc123'), false);
  assert.equal(
    isSafeSightingPhotoUrl(
      'https://ik.imagekit.io/demo123/faunexis/sightings/alice_1/sgt_abc123.evil.jpg',
      'alice_1',
      'sgt_abc123',
    ),
    false,
  );
  assert.match(rules, /ik\\\\\.imagekit\\\\\.io/);

  // 23. Optional photoFileId validation preserves backward compatibility with 21-key docs and blocks traversal
  assert.equal(isValidSightingPhotoFileId('6762a1b2c3d4e5f6a7b8c9d0'), true);
  assert.equal(isValidSightingPhotoFileId('sightings/alice_1/sgt_abc123.jpg'), true);
  assert.equal(isValidSightingPhotoFileId('../secret'), false);
  assert.equal(isValidSightingPhotoFileId(''), false);
  assert.equal(isValidSightingPhotoFileId('a'.repeat(201)), false);
  assert.match(rules, /keys\.size\(\) >= 21\s*&& keys\.size\(\) <= 22/);
  assert.match(rules, /function isValidSightingPhotoFileId\(val\)/);

  // Detections list enforces resource.data.ownerId
  assert.match(
    rules,
    /allow list: if isVerifiedOwner\(userId\)\s*&& resource\.data\.ownerId == request\.auth\.uid;/,
  );

  // 24. DetectionRecord ImageKit photo URLs are strictly bound to owner UID and detection ID
  assert.match(rules, /function isValidDetectionPhotoUrl\(url\)/);
  assert.match(rules, /function isBoundDetectionPhotoUrl\(url, ownerUid, detectionId\)/);
  assert.match(rules, /keys\.size\(\) >= 14\s*&& keys\.size\(\) <= 16/);
  assert.match(
    rules,
    /isBoundDetectionPhotoUrl\(incoming\(\)\.photoUrl, userId, detectionId\)/,
  );
  assert.match(
    rules,
    /affectedKeys\(\)\.hasOnly\(\['photoUrl', 'photoFileId', 'hasLocalPhoto', 'updatedAt'\]\)/,
  );
  const validDetIkUrl =
    'https://ik.imagekit.io/hxpuabtmw/faunexis/detections/alice_1/det_abc123_z9K2m.jpg?updatedAt=12345';
  assert.equal(isSafeDetectionPhotoUrl(validDetIkUrl, 'alice_1', 'det_abc123'), true);
  assert.equal(isSafeDetectionPhotoUrl(validDetIkUrl, 'bob_2', 'det_abc123'), false);
  assert.equal(isSafeDetectionPhotoUrl(validDetIkUrl, 'alice_1', 'det_other'), false);
  assert.equal(
    isSafeDetectionPhotoUrl(
      'https://ik.imagekit.io/hxpuabtmw/faunexis/sightings/alice_1/det_abc123.jpg',
      'alice_1',
      'det_abc123',
    ),
    false,
  );
  assert.equal(isSafeDetectionPhotoUrl('blob:https://example.com/123', 'alice_1', 'det_abc123'), false);
  assert.equal(isSafeDetectionPhotoUrl('data:image/jpeg;base64,abc', 'alice_1', 'det_abc123'), false);
  assert.equal(
    isSafeDetectionPhotoUrl(
      'https://ik.imagekit.io/hxpuabtmw/faunexis/detections/alice_1/det_abc123.evil.jpg',
      'alice_1',
      'det_abc123',
    ),
    false,
  );

  // 25. Consistent, null-safe admin authorization across firestore.rules and storage.rules (old admin removed)
  const fsAdminBlock = /function isAdmin\(\)\s*\{[\s\S]*?\}/.exec(rules)?.[0] ?? '';
  assert.match(fsAdminBlock, /isVerifiedUser\(\)/);
  assert.match(fsAdminBlock, /'email' in request\.auth\.token && request\.auth\.token\.email\.lower\(\) == 'tech\.operations123@gmail\.com'/);
  assert.equal(/naikspoorthi6@gmail\.com/i.test(rules), false, 'old admin email must not remain in firestore.rules');
  assert.match(fsAdminBlock, /request\.auth\.token\.get\('admin', false\) == true/);
  assert.match(fsAdminBlock, /exists\(\/databases\/\$\(database\)\/documents\/admins\/\$\(request\.auth\.uid\)\)/);

  const storageAdminBlock = /function isAdmin\(\)\s*\{[\s\S]*?\}/.exec(storageRules)?.[0] ?? '';
  assert.match(storageAdminBlock, /isVerifiedUser\(\)/);
  assert.match(storageAdminBlock, /'email' in request\.auth\.token && request\.auth\.token\.email\.lower\(\) == 'tech\.operations123@gmail\.com'/);
  assert.equal(/naikspoorthi6@gmail\.com/i.test(storageRules), false, 'old admin email must not remain in storage.rules');
  assert.match(storageAdminBlock, /request\.auth\.token\.get\('admin', false\) == true/);

  console.log(`All 25 security checks passed against ${path.basename(rulesPath)} and storage.rules.`);
}

runTests();
