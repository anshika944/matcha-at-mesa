# Consent Binding Design

## What An Attestation Is Tied To

| Bound item | Applies to | Stored as |
|---|---|---|
| Person name as written | Student and mentor consent | person_label, matched against the story text after normalising |
| Attribution (how they are described) | Student and mentor consent | attribution, matched the same way |
| Quotations | Scopes name_and_quote and full_story | md5 of each normalised quotation (bound_quote_hashes) |
| Story type | Student and mentor consent | bound_story_type |
| Photograph | Photo clearance | bound_image_path, plus the media asset still marked cleared |
| Scope and publication use | All | scope, publication_use (immutable, so a change needs a new attestation) |

The whole-story hash is not used. `bound_hash` is a display and audit fingerprint only. Validity is derived every time by `attestation_review()`, so it cannot go stale or be skipped.

## Invalidation Rules (State Becomes Requires Review)

| Reason code | Trigger |
|---|---|
| person_not_found | The name no longer appears in the headline, summary or body |
| attribution_changed | The attribution text no longer appears |
| story_type_changed | Student story became another type, or the reverse |
| quote_added | A quotation appears in a story attested for the name only |
| quote_changed | A quotation that was not attested is present (new or reworded) |
| quotes_unclear | Quotation marks are unbalanced, so quotations cannot be read reliably (human review) |
| photo_replaced | image_path differs from the attested one, or the image was removed |
| media_not_cleared | The media asset is no longer marked cleared |
| identity_unclear | The saved name, description or story type is missing or normalises to nothing |
| scope_unclear | The kind, scope or publication use is unknown, missing or inconsistent |
| story_removed | The story is deleted |
| legacy_unbound | Recorded under 3f, before binding existed |

## Edits That Do Not Invalidate

| Edit | Why it is safe |
|---|---|
| Wording elsewhere, added sentences, headline changes | Not consent relevant |
| Capitalisation, spacing, punctuation, curly versus straight quotation marks | Normalised before comparing |
| Removing a quotation | The content narrows |
| Reordering quotations | Compared as a set |

## Database Enforcement

| Mechanism | Effect |
|---|---|
| edition_blockers uses attestation_review | Approval and publishing are refused by the database while any approved story is missing, revoked or requires review |
| Attestation rows are immutable and never deleted | A new record replaces an old one; the old one stays as revoked |
| attestation_events is append-only | Records, replacements, revocations and every flag or return to valid, with reason codes only |
| Functions are full admin only with an auth.uid() check | Editors, anonymous users and the service role are refused |
| Triggers on stories and media write flagged_review and returned_valid events | The history shows when a change moved a record |

## Known Limits

| Limit | Note |
|---|---|
| Matching is textual | A person described by a nickname or a pronoun only is not detected as a different person |
| Quotation detection needs quotation marks | An unquoted paraphrase is treated as ordinary text |
| Unfamiliar quotation styles (guillemets, low-9 and single curly quotes) | Not parsed, so any story using them needs manual review (quotes_unclear) |
| Names and descriptions match as whole words | "Priya" is not found inside "Priyanka"; a changed or longer word is reported as person_not_found |
| Anything undecidable | Reported as a reason and never as valid: the review function fails closed |
| Quotations under 8 characters are ignored | Short scare quotes are not treated as quotes |
| Scope full_story accepts any quotation present at attestation time, not future ones | A new quotation always needs review |
