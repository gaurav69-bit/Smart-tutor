# Week 6 backend integration handover — ST-114–118

Status: **Approval Pending**. Candidate implementation, not a production release.

## Review and merge order

- PR #59 (ST-178) documents the proposed Week 7 course/enrolment contract independently.
- PR #60 (ST-114/115) adds scheduling migration 012 and service.
- PR #61 (ST-116) stacks on #60 and adds migration 013 and catalogue service.
- PR #62 (ST-117/118) stacks on #61 and adds migration 014, private files, HTTP composition, availability protection, scheduling retry and combined regressions.
- Review the cumulative #62 changes before accepting the feature. Coordinator must reconcile branches against current develop, including other teammates' booking/auth/UI contracts. Do not treat individual green checks as a deployment approval. No production merge or deployment performed.

## Database and transaction contracts

Migrations 012–014 add booking_requests, tutoring_sessions, session_events, session_change_requests, session_reminder_intents, learning_resources, resource_views, resource_events, resource_files and resource_upload_intents. Existing migration ledger remains explicit. Replay is a no-op; unexpected partial schema must be reviewed rather than overwritten. Times are epoch milliseconds internally and explicit-offset ISO timestamps at scheduling endpoints. Sydney display conversion belongs to the client.

Assignment requires recent administrator authentication, a pending request, verified approved participants, explicit tutor subject eligibility, effective availability and no overlapping scheduled student/tutor session. Conflicting writes lock relevant account rows. Deadlocks explicitly reported as rolled back by MySQL are retried at most twice. Availability removal and exception creation conservatively reject any overlap with an existing scheduled session. Session changes retain history; approved rescheduling/cancellation replaces or cancels the pending reminder intent; completion records attendance. Reminder intents are not delivered notifications; the notification worker remains a separate integration dependency.

## Candidate HTTP contracts

Enable only with trusted configuration: createApp(db, {allowedOrigin, checkRateLimit, week6Integration:{authenticateAdmin, inspectPdf?, storage?}}). Existing session cookie is st_session. The origin must match configured origin for mutations. The caller does not supply an authenticated actor identity. Do not enable in hosted runtime until reviewed and coordinated. The endpoints below are implemented candidates, not proof that the frontend or external contract already matches.

- POST /api/admin/booking-requests/:id/assign: tutor_id; optional starts_at and ends_at.
- POST /api/sessions/:id/changes: kind cancel/reschedule, reason, starts_at and ends_at for reschedule.
- POST /api/admin/sessions/:id/changes/:changeId/review: decision approve/reject and reason.
- POST /api/admin/sessions/:id/complete: attendance attended/student_absent/tutor_absent/both_absent and reason.
- GET /api/resources: scope published/own/admin, subject_id, tutor_id, keyword, difficulty, type, page, limit. Response items,total,page,limit. Authenticated access.
- POST /api/resources and PATCH /api/resources/:id: title, description, subject_id, difficulty beginner/intermediate/advanced, type pdf/image; patch additionally requires version.
- GET /api/resources/:id: authorized metadata. POST /api/resources/:id/views: JSON object, records an authorized student view.
- POST /api/resources/:id/publish and /delete: version. Tutor publishes own validated draft; administrator edits/deletes published resources with recent authentication. Deletion is logical.
- PUT /api/resources/:id/file: raw application/pdf or supported still image, X-Resource-Version header, maximum 3 MiB.
- POST /api/resources/:id/uploads: version, byte_length, sha256 (lowercase hex); returns intent_id, expiry, signed URL and required headers.
- POST /api/resources/:id/uploads/:intent/finish: version. Revalidates ownership, expiry, exact byte count and SHA-256 before writing a new immutable private key.
- GET /api/resources/:id/file: authorized attachment bytes or a short-lived signed download URL.

The current candidate does not implement booking-request creation/withdrawal or a session listing API; those must be coordinated with the responsible teammate. JSON errors use the existing error envelope. Check all names, fields and UI integration against the agreed team contract before release.

## Storage provider prerequisites

Small PDFs and sanitized still images use database storage (3 MiB max). Larger PDFs use private object storage (over 3 MiB, up to 20 MiB). Images are decoded and re-encoded as WebP using existing bounded photo sanitizer (maximum 1024 px dimension); confirm educational readability requirement before release. PDF gate accepts a conservative classic-xref static subset and rejects unsupported constructs. It is not a general-purpose parser or malware scanner; some legitimate PDFs will be rejected.

The adapter requires an injected S3-compatible SDK client, command constructors, presigner and private bucket. The hosting coordinator must supply and review SDK/runtime configuration, private bucket policies, exact allowed-origin PUT CORS and required checksum/content-type headers, staging expiry (one day), credentials and final-key retention/reconciliation. Signed PUT lifetime 300 seconds; GET lifetime 60 seconds. Confirm provider actually enforces signed headers and checksum and conditional put, and test with non-production synthetic files. Never expose credentials in repository or screenshots. Failed/ambiguous final promotion can leave an orphan; reconcile against DB references before deleting. No live provider or hosted redeploy persistence evidence exists yet.

## Reproduce verification

From apps/api: npm ci; npm run build; npm test. To run the specific booking regression in a disposable MySQL 8.4 instance only: configure DB_CLIENT=mysql2, DB_HOST=127.0.0.1, DB_NAME=smarttutor_test and appropriate local test credentials; set TEST_MYSQL=1 and run node --test --test-name-pattern "real MySQL" tests/week6-lifecycle.test.js. The backend-ci workflow explicitly invokes this test. Never use production credentials for integration tests.

Verified evidence for commit d702ff83699941ab4e1b69397de1524bd54f5ce5: https://github.com/gaurav69-bit/Smart-tutor/actions/runs/48498100493. API npm test: 133 pass, 0 fail, 15 skipped (MySQL-only tests gated); hosted adapter checks: 3 pass, 0 fail. General MySQL job separately executed the ST-118 scheduling test successfully. HTTP test used actual local Express and session cookies on disposable SQLite; signed-intent regression used simulated storage and a synthetic inspector, with PDF structure tested separately. Build passed; browser workflow was still running at the time of recording. Recheck current head before acceptance.

## Outstanding acceptance boundaries

Live provider signing/PUT/GET, hosted persistence after redeploy, final contract reconciliation, independent review, and merge/deployment acceptance remain outstanding. Do not mark Jira Done solely from this candidate handover or green CI. No academic report or presentation is included.
