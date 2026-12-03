# Week 5 — ST-109–ST-113 technical handoff
Approval Pending | 3 December 2026 | AI-assisted implementation and verification; source authorship retained.

## Architecture
React/Vite frontend uses same-origin Express API; cookie tokens are hashed and resolved against persisted sessions. Trusted admin identity and recent-password proof gate mutations. Knex supports SQLite and MySQL/TiDB; migrations are explicit release-owner operations. WEEK5_ENABLED is an opt-in runtime setting (requires ACCOUNTS_ENABLED); no deployment or migration is triggered by this document.

| Jira | Implementation | Evidence / remaining requirement |
| --- | --- | --- |
| ST-109 | admin-account-service, admin HTTP routes, student enrolment, shared username reservations, student activation | Audit history, session/OTP revocation, role and recent-auth checks verified. Activation policy still provisional. |
| ST-110 | tutor-profile-service, profile HTTP routes, subjects/profile_subjects/settings | Approved verified tutor visibility, search/filter/pagination, role-specific edits and registration synchronization tested. Free-text catalogue policy and genuine review source require team confirmation; rating null/reviews empty rather than fabricated. |
| ST-111 | profile-photo-service, profile HTTP routes, profile_photos | Still JPEG/PNG/WebP validation, 3 MiB limits, pixel bounds, metadata-stripping WebP rewrite, private owner/public eligible tutor access tested. Hosted redeployment persistence outstanding. |
| ST-112 | tutor-availability-service and HTTP routes | Explicit timezone offsets, UTC epoch milliseconds, half-open intervals, exceptions, per-user transaction locks, overlap rejection, indexed ranges. Public directory provisional 30-day/50-segment horizon. Week 6 booking conflict checks not implemented here. |
| ST-113 | week5-runtime, cross-feature tests, browser fixtures, migration checks | Combined local and disposable MySQL checks passed; hosted and peer acceptance outstanding. |

## API contract summary
GET /api/subjects; GET /api/tutors (array, optional q/subject/page/limit); GET /api/tutors/:id; GET/PATCH /api/profile; POST /api/profile/photo (multipart file); GET /api/profile/photo; GET /api/users/:id/photo.
GET /api/tutors/:id/availability; GET /api/profile/availability; POST /api/profile/availability/:kind; DELETE /api/profile/availability/:kind/:id.
GET /api/admin/users; PATCH /api/admin/users/:id; POST /api/admin/students; POST /api/auth/reauth.
Provisional activation: POST /api/admin/students/:id/activation; POST /api/admin/students/:id/activation/cancel; POST /api/auth/activate-student. Recently authenticated admin issues/cancels, 60-second reissue cooldown, 24-hour single-use token, recipient sets password and accepts terms, no automatic session. Automatic approval and verification on acceptance apply only to admin-enrolled students, pending team decision.

## Database
Migrations 005 audit; 006 enrolments; 007 subjects/profiles; 008 durable photo bytes; 009 Jahid's admin invitations; 010 availability/exceptions; 011 shared username reservations. Earlier migration keys retained. Backfill of conflicting usernames fails closed for manual reconciliation.

## Verified results
- PR #43 at 58da4ab: build 47029844059, backend 47029844054, browser 47029844036 all success; 43 main browser tests and 1 configured CAPTCHA test. Browser evidence archive ID 15683540944. Real local tutor registration/verification/login/profile/photo/discovery walkthrough; availability created through HTTP. Not live hosting.
- PR #47 at 7b00f1f: build 47029985004, backend 47029985171, browser 47029985157 all success. 116 API passes, 0 failures, 14 MySQL-only skips in default run, 2 hosting adapter passes, both separate disposable MySQL jobs successful; 43+1 browser passes. Jahid's extra two-admin race, replaced token and single audit event checks. Newer heads require independent verification.
- PR #36 at 7076b5b: backend 47017958808 passed disposable MySQL photo reconnect persistence; not actual redeployment.
- PR #39 at 4fbac22: backend 47022656477 passed availability concurrency.
- CI evidence: https://github.com/gaurav69-bit/Smart-tutor/actions/runs/47029844036 and https://github.com/gaurav69-bit/Smart-tutor/actions/runs/47029985171

## Release acceptance checklist (not yet executed)
1. Team agrees activation, catalogue/review source and frontend contracts; peer reviews current heads. Coordinate stacked PRs 40, 43, 47 and overlapping 44–46; do not merge competing implementations.
2. Release owner approves hosted test environment, TLS, migration ledger and mail/Turnstile configuration. Run reviewed migrations separately; verify schema. No secrets in logs or Git.
3. With synthetic authorized test accounts only: verify approved tutor profile and photo bytes, access denial for private/student/suspended photos, availability and exceptions. Record checks before and after approved redeployment, compare persisted IDs and bytes, clean up only scoped synthetic data. Confirm actual email inbox delivery and OTP/activation.
4. Record genuine results and discrepancies in Jira, review and merge through develop. Do not mark Done on CI alone.
