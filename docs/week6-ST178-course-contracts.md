# ST-178 — Course and unit contracts (Week 6 proposal; approval pending)

## Scope and existing foundations
Week 7 implementation, not a deployed feature. Reuse users, subjects, profile_subjects, existing account activation records (student_enrolments), and the scheduling services. Do not reinterpret account provisioning as course membership. Student activation follows ST-177; verified approved tutors remain required. Existing All catalogue label is not an automatic qualification for every subject. Course units refer to explicit subject IDs. No invented counts or historical memberships.

## Proposed additive data model
- courses: id, unique code, title, status (draft/launched/archived), starts_ms nullable until launch, version, created_by, timestamps. UTC epoch milliseconds; explicit offset input, ISO UTC response, Australia/Sydney display. Archive, do not delete.
- course_units: id, course_id FK, subject_id FK, title, unique(course_id,subject_id), archived flag. Reuse subjects; no new catalogue semantics.
- unit_tutor_allocations: id, unit_id, tutor_id, active flag, allocated_by, starts_ms, ended_ms; keep historical allocations. Separate current allocation table keyed (unit_id,tutor_id), FK to allocation history, allows reallocation without deleting history. Only active verified approved Tutors with explicit eligible subject relationship. Launch requires each active unit to have an eligible tutor.
- unit_enrolment_history: id, unit_id, student_id, actor_id, status (active/cancelled), started_ms, ended_ms, reason, replacement_of nullable; preserve historical rows.
- active_unit_enrolments: (student_id,unit_id) composite primary key, enrolment_id unique FK. Index unit_id for roster; count globally by student_id, not course. Each active membership consumes one of FOUR slots; profile interests and multiple bookings consume none. Cancel removes current pointer only, updates history atomically.
- course_membership_events: id, actor_id, course/unit/enrolment references, action, before/after JSON (no secrets), created_ms. 
- membership_commands: actor_id + idempotency_key unique, normalized request digest, result reference/status. Key reuse with different payload 409. Store receipt in same transaction as mutation. Never store raw credentials.

## Transactions and permissions
Use existing trusted session/recent-admin adapters. Authenticate actor, lock affected user rows in stable order (coordinate existing adapter actor-first ordering; bounded retry on deadlock), then course/unit rows in sorted order; use locking current reads in MySQL/TiDB. Every mutation of a student's active pointers locks that student row, including admin enrolment, student cancellation/replacement, and future admin cancellation. Recheck current state, eligibility, course/unit status, duplicate, and count <4 after locking. For replacement, lock same student, validate target and original, change original history/current pointer and insert replacement/current pointer in ONE transaction. Any failure rolls back both; retry of same command returns same receipt. At four, replacement is permitted if net count remains four. Race tests: two admins at three memberships, concurrent cancellation and replacement, duplicate, fifth, rollback, retries. Use current-read checks, not stale snapshot counts. SQLite single writer and disposable MySQL tests; hosted TiDB acceptance separate. No migration applied in Week 6; reserve names with integration owner before additive tracked migrations; existing migration runner refuses partial untracked schema; replay must return no new versions; no reset.

## Proposed HTTP contract (review with ST-44/ST-177/ST-179)
All authenticated routes use same-origin mutation guard, validated JSON, bounded pagination, no-store; ID from trusted session not request body except explicit admin target. Errors use {error:{code,message}}; 400 validation, 403 role/recent auth, 404 inaccessible IDs, 409 duplicate/limit/state/idempotency conflict, 503 unavailable. Mutations accept Idempotency-Key header (1–128 safe ASCII characters).
| Method / path | Actor | Payload / result |
|---|---|---|
| POST /api/admin/courses | recent admin | {code,title,units:[{subject_id,title}]} → 201 course draft |
| PATCH /api/admin/courses/:id/start | recent admin | {starts_at,version} → updated course |
| POST /api/admin/courses/:id/launch | recent admin | {version} → launched; valid start and eligible allocations |
| POST /api/admin/units/:id/tutors | recent admin | {tutor_id} → allocation |
| DELETE /api/admin/units/:id/tutors/:tutorId | recent admin | reason + version → archived allocation; reject removal if launch eligibility lost or active future assignments need reconciliation |
| POST /api/admin/units/:id/enrolments | recent admin | {student_id} → 201 membership |
| GET /api/courses | active verified role | scoped course summaries, starts_at, status; Student own enrolments, Tutor allocated units, admin all |
| GET /api/units/:id | scoped role | unit metadata; Tutor assigned roster only, Student own record only |
| GET /api/me/enrolments | Student | {active_count,limit:4,items:[...]} |
| POST /api/me/enrolments/:id/cancel | owning Student | {reason} → cancelled record; no admin approval |
| POST /api/me/enrolments/:id/replace | owning Student | {unit_id,reason} → new membership; atomic, no admin approval; target launched/eligible |
 
Responses expose IDs, status, UTC ISO timestamps, version and role-appropriate names only; no email/addresses/credentials/other students for Student. No invented availability or stats. Course start-date changes keep history and do not silently move booked sessions. Future integration: bookings reference unit_id and check current membership and tutor allocation; preserve historical bookings and cancellation reason, coordinate active future session reconciliation rather than silently remove. Private resources scope to authorised unit membership/allocation; historical access policy for messaging to be confirmed in ST-121. Week 8 aggregates from current pointers/actual event records.

## Review gates
Gaurav: migration/release ordering and contract; Jahid Hasan: role/activation/membership access; Jahidul: payload/UI mapping. No approval implied. Implementation and concurrency/hosted checks in ST-180/ST-181/ST-129.
