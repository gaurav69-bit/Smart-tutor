// Explicit synthetic HTTP-contract fixtures, NOT connected-backend acceptance.
import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
const response = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
async function fixture(page, role = "student") {
  const state = {
    role,
    requests: [],
    fail: false,
    messages: [
      {
        id: 1,
        sender_id: 3,
        body: "A test message",
        created_at: "2027-01-01T00:00:00Z",
      },
    ],
    sent: 0,
  };
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname,
      body = req.postData();
    if (!path.startsWith("/api/")) return route.continue();
    state.requests.push({
      path,
      method: req.method(),
      body,
      headers: req.headers(),
    });
    if (path === "/api/auth/me")
      return route.fulfill(
        response({
          account: {
            id: 2,
            name: "Synthetic Owner",
            email: "owner@example.test",
            role: state.role,
          },
        }),
      );
    if (path === "/api/profile/photo")
      return route.fulfill(response({ error: { code: "NOT_FOUND" } }, 404));
    if (path === "/api/subjects")
      return route.fulfill(response([{ id: 1, name: "Mathematics" }]));
    if (path === "/api/tutors")
      return route.fulfill(
        response([
          {
            id: 3,
            name: "Synthetic Tutor",
            bio: "Test tutor",
            subjects: [{ id: 1, name: "Mathematics" }],
          },
        ]),
      );
    if (state.fail)
      return route.fulfill(
        response({ error: { code: "SERVICE_UNAVAILABLE" } }, 503),
      );
    if (req.method() !== "GET") {
      if (path.endsWith("/messages")) {
        state.sent++;
        state.messages.push({
          id: 2,
          sender_id: 2,
          body: JSON.parse(body).body,
          created_at: "2027-01-02T00:00:00Z",
        });
      }
      return route.fulfill(
        response(
          path.endsWith("/messages")
            ? state.messages.at(-1)
            : path === "/api/admin/sessions"
              ? { id: 8, status: "scheduled" }
              : path.endsWith("/withdraw")
                ? { id: 1, status: "withdrawn" }
                : path === "/api/admin/courses"
                  ? { id: 8, status: "draft", version: 1 }
                  : { id: 8, status: "pending" },
        ),
      );
    }
    let items = [];
    if (path === "/api/booking-requests")
      items = [
        {
          id: 1,
          status: "pending",
          student_id: 2,
          subject_id: 1,
          starts_at: "2027-05-05T00:00:00Z",
          ends_at: "2027-05-05T01:00:00Z",
          goals: "Algebra practice",
        },
      ];
    if (path === "/api/sessions")
      items = [
        {
          id: 2,
          status: "scheduled",
          student_id: 2,
          tutor_id: 3,
          subject_id: 1,
          version: 1,
          starts_at: "2027-05-05T00:00:00Z",
          ends_at: "2027-05-05T01:00:00Z",
        },
      ];
    if (path === "/api/resources")
      items = [
        {
          id: 4,
          tutor_id: 3,
          title: "Synthetic algebra",
          description: "Local fixture",
          type: "pdf",
          difficulty: "beginner",
          status: "published",
          version: 1,
        },
      ];
    if (path === "/api/conversations")
      items = [{ id: 5, title: "Session discussion", unread_count: 1 }];
    if (path === "/api/conversations/5/messages")
      items = [...state.messages, state.messages[0]];
    if (path === "/api/notifications")
      items = [
        {
          id: 6,
          title: "Session changed",
          body: "Test notification",
          path: "/dashboard/sessions",
        },
      ];
    if (path === "/api/announcements")
      items = [{ id: 7, title: "Team update", body: "Synthetic announcement" }];
    if (path === "/api/courses")
      items = [
        {
          id: 8,
          title: "Synthetic course",
          code: "TEST",
          version: 1,
          status: "draft",
          units: [
            {
              id: 9,
              title: "Algebra",
              subject_id: 1,
              tutors: [],
              students: [{ id: 2, name: "Test Student", active_count: 3 }],
            },
          ],
        },
      ];
    return route.fulfill(
      response({ items, total: items.length, page: 1, limit: 12 }),
    );
  });
  return state;
}
for (const role of ["student", "tutor", "admin"])
  for (const width of [390, 768, 1440])
    test(`${role} learning views at ${width}px (synthetic contract)`, async ({
      page,
    }, info) => {
      await fixture(page, role);
      await page.setViewportSize({ width, height: 950 });
      const errors = [];
      page.on(
        "pageerror",
        (e) => (errors.push(e.message), console.log("PAGE ERROR", e.message)),
      );
      for (const view of [
        "sessions",
        "resources",
        "messages",
        "notifications",
        "announcements",
        ...(role === "admin" ? ["courses"] : []),
      ]) {
        await page.goto(`/#/dashboard/${view}`);
        await expect(
          page.getByRole("heading", {
            level: 1,
            name: {
              sessions: "Sessions and requests",
              resources: "Learning resources",
              messages: "Messages",
              notifications: "Notifications",
              announcements: "Announcements",
              courses: "Courses and enrolments",
            }[view],
          }),
        ).toBeVisible();
        await expect(page.getByText("Loading records…")).toHaveCount(0);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: info.outputPath(`${role}-${view}-${width}.png`),
          fullPage: true,
        });
      }
      expect(errors).toEqual([]);
    });
test("Student booking sends UTC, protects duplicate submit and preserves failed draft", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/#/book");
  const form = page.getByRole("form", { name: "Request a tutoring session" });
  await form
    .getByRole("combobox", { name: "Subject", exact: true })
    .selectOption("1");
  await form.getByLabel("Preferred start").fill("2027-05-05T10:00");
  await form
    .getByRole("combobox", { name: "Preferred Tutor", exact: true })
    .selectOption("3");
  await form.getByLabel("Preferred end").fill("2027-05-05T11:00");
  await form.getByLabel("Learning goals").fill("Understand algebra");
  state.fail = true;
  await form.getByRole("button", { name: "Send booking request" }).click();
  await expect(page.getByRole("alert")).toContainText("unavailable");
  await expect(form.getByLabel("Learning goals")).toHaveValue(
    "Understand algebra",
  );
  const first = state.requests.find((x) => x.method === "POST");
  expect(JSON.parse(first.body).starts_at).toMatch(/Z$/);
  expect(JSON.parse(first.body)).toMatchObject({
    preferred_tutor_id: 3,
    subject_id: 1,
    duration_minutes: 60,
    goals: "Understand algebra",
  });
  expect(Object.keys(JSON.parse(first.body)).sort()).toEqual(
    [
      "preferred_tutor_id",
      "subject_id",
      "duration_minutes",
      "goals",
      "starts_at",
    ].sort(),
  );
  expect(first.headers["idempotency-key"]).toBeTruthy();
  state.fail = false;
  await form.getByRole("button", { name: "Send booking request" }).click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "The service confirmed this action." }),
  ).toBeVisible();
  const attempts = state.requests.filter((x) => x.method === "POST");
  expect(attempts[1].headers["idempotency-key"]).toBe(
    first.headers["idempotency-key"],
  );
});
test("Student cannot open administrator course controls", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/#/dashboard/courses");
  await expect(
    page.getByRole("heading", { name: "Courses and enrolments" }),
  ).toHaveCount(0);
  expect(state.requests.some((x) => x.path.includes("/admin/courses"))).toBe(
    false,
  );
});
test("session cancellation requires confirmation and sends version", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/#/dashboard/sessions");
  await page.getByRole("button", { name: "View session 2" }).click();
  const form = page.getByRole("form", { name: "Request cancellation" });
  await form.getByLabel("Reason").fill("No longer available");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  expect(state.requests.filter((x) => x.method === "POST")).toHaveLength(0);
  await page
    .getByRole("dialog", { name: "Confirm Request cancellation" })
    .getByRole("button", { name: "Confirm action" })
    .click();
  await expect
    .poll(() => state.requests.filter((x) => x.method === "POST").length)
    .toBe(1);
  expect(
    JSON.parse(state.requests.find((x) => x.method === "POST").body),
  ).toEqual({ kind: "cancel", reason: "No longer available", version: 1 });
});
test("messaging deduplicates history, keeps focus/draft during polling and stops on navigation", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/#/dashboard/messages");
  await page.getByRole("button", { name: "Read conversation 5" }).click();
  await expect(page.getByText("A test message", { exact: true })).toHaveCount(
    1,
  );
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Preserved draft");
  await composer.focus();
  const before = state.requests.length;
  await expect
    .poll(() => state.requests.length, { timeout: 8000 })
    .toBeGreaterThan(before);
  await expect(composer).toHaveValue("Preserved draft");
  await expect(composer).toBeFocused();
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect.poll(() => state.sent).toBe(1);
  await expect(
    page.getByText("Preserved draft", { exact: true }),
  ).toBeVisible();
  await page.goto("/#/dashboard/profile");
  const count = state.requests.filter((x) =>
    x.path.includes("/conversations"),
  ).length;
  await page.waitForTimeout(5200);
  expect(
    state.requests.filter((x) => x.path.includes("/conversations")).length,
  ).toBe(count);
});
test("course creation uses canonical subject IDs; enrolment remains admin-only", async ({
  page,
}) => {
  const state = await fixture(page, "admin");
  await page.goto("/#/dashboard/courses");
  const form = page.getByRole("form", { name: "Create course draft" });
  await form.getByLabel("Course code").fill("MATH101");
  await form.getByLabel("Course title").fill("Mathematics");
  await form.getByLabel("Unit 1 subject").selectOption("1");
  await form.getByLabel("Unit 1 title").fill("Algebra");
  await form
    .getByRole("button", { name: "Create course", exact: true })
    .click();
  await expect
    .poll(() =>
      state.requests.some(
        (x) => x.path === "/api/admin/courses" && x.method === "POST",
      ),
    )
    .toBe(true);
  expect(
    JSON.parse(
      state.requests.find((x) => x.path === "/api/admin/courses").body,
    ),
  ).toEqual({
    code: "MATH101",
    title: "Mathematics",
    units: [{ subject_id: 1, title: "Algebra" }],
  });
  await page.getByRole("button", { name: "Manage course 8" }).click();
  await expect(
    page.getByText("Test Student — 3 / 4 active units"),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Approved eligible Tutor" }),
  ).toContainText("Synthetic Tutor");
});

test("communication polling retains a visibly stale snapshot and draft, then recovers", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/#/dashboard/messages");
  await page.getByRole("button", { name: "Read conversation 5" }).click();
  await expect(page.getByText("A test message", { exact: true })).toBeVisible();
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Keep this through a temporary outage");
  await composer.focus();
  state.fail = true;
  await expect(page.getByText(/Showing previously loaded records/).first()).toBeVisible({ timeout: 9000 });
  await expect(page.getByText("A test message", { exact: true })).toBeVisible();
  await expect(composer).toHaveValue("Keep this through a temporary outage");
  await expect(composer).toBeFocused();
  expect(state.sent).toBe(0);
  state.fail = false;
  state.messages.push({ id: 3, sender_id: 3, body: "Recovered update", created_at: "2027-01-03T00:00:00Z" });
  await expect(page.getByText("Recovered update", { exact: true })).toBeVisible({ timeout: 9000 });
  await expect(page.getByText(/Showing previously loaded records/)).toHaveCount(0, { timeout: 9000 });
  await expect(composer).toHaveValue("Keep this through a temporary outage");
});

for (const status of [401, 403]) test(`communication clears protected history and stops polling after ${status}`, async ({ page }) => {
  const state = await fixture(page);
  let revoked = false;
  let rejectedReads = 0;
  await page.route("**/api/conversations**", async (route) => {
    if (!revoked) return route.fallback();
    rejectedReads++;
    return route.fulfill(response({ error: { code: status === 401 ? "AUTH_REQUIRED" : "FORBIDDEN" } }, status));
  });
  await page.goto("/#/dashboard/messages");
  await page.getByRole("button", { name: "Read conversation 5" }).click();
  await expect(page.getByText("A test message", { exact: true })).toBeVisible();
  revoked = true;
  await expect(page.getByRole("button", { name: "Read conversation 5" })).toHaveCount(0, { timeout: 9000 });
  await expect(page.getByText("A test message", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toHaveCount(0);
  await expect(page.getByText(/Showing previously loaded records/)).toHaveCount(0);
  const reads = rejectedReads;
  await page.waitForTimeout(5200);
  expect(rejectedReads).toBe(reads);
  expect(state.sent).toBe(0);
});
test("unavailable service shows retry without invented records", async ({
  page,
}) => {
  const state = await fixture(page);
  state.fail = true;
  await page.goto("/#/dashboard/resources");
  await expect(page.getByRole("alert")).toContainText("unavailable");
  await expect(
    page.getByRole("heading", { name: "Synthetic algebra" }),
  ).toHaveCount(0);
  state.fail = false;
  await page.getByRole("button", { name: "Retry list" }).click();
  await expect(
    page.getByRole("heading", { name: "Synthetic algebra" }),
  ).toBeVisible();
});

test("booking withdrawal and assignment follow the proposed ST-44 routes", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/#/dashboard/sessions");
  await page
    .getByRole("form", { name: "Withdraw request 1" })
    .getByRole("button", { name: "Withdraw", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm action" })
    .click();
  await expect
    .poll(() =>
      state.requests.some(
        (r) =>
          r.path === "/api/booking-requests/1/withdraw" && r.method === "POST",
      ),
    )
    .toBe(true);
  expect(
    JSON.parse(state.requests.find((r) => r.path.endsWith("/withdraw")).body),
  ).toEqual({});
  state.role = "admin";
  await page.reload();
  const assign = page.getByRole("form", { name: "Assign request 1" });
  await assign.getByLabel("Approved tutor ID").fill("3");
  await assign
    .getByRole("button", { name: "Assign tutor", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm action" })
    .click();
  await expect
    .poll(() =>
      state.requests.some(
        (r) => r.path === "/api/admin/sessions" && r.method === "POST",
      ),
    )
    .toBe(true);
  expect(
    JSON.parse(
      state.requests.find((r) => r.path === "/api/admin/sessions").body,
    ),
  ).toMatchObject({ booking_request_id: 1, tutor_id: 3 });
});

test("private resource upload validates bounds and signed location before transfer", async ({
  page,
}) => {
  await fixture(page, "tutor");
  await page.goto("/#/dashboard/resources");
  const results = await page.evaluate(async () => {
    const { validateFile, validateUploadTicket } = await import(
      "/src/api/resourceFiles.js"
    );
    const rejects = (fn) => {
      try {
        fn();
        return false;
      } catch {
        return true;
      }
    };
    const now = Date.now(),
      ticket = {
        intent_id: "11111111-1111-4111-8111-111111111111",
        url: "https://uploads.example.test/private/key?signature=test",
        expires_at: new Date(now + 240000).toISOString(),
      };
    return [
      rejects(() => validateFile({ size: 0, type: "application/pdf" }, "pdf")),
      rejects(() =>
        validateFile(
          { size: 20 * 1024 * 1024 + 1, type: "application/pdf" },
          "pdf",
        ),
      ),
      rejects(() =>
        validateFile({ size: 3 * 1024 * 1024 + 1, type: "image/png" }, "image"),
      ),
      rejects(() => validateFile({ size: 1, type: "image/svg+xml" }, "image")),
      rejects(() => validateUploadTicket(ticket, undefined, now)),
      rejects(() =>
        validateUploadTicket(
          { ...ticket, url: "https://evil.example.test/upload" },
          "https://uploads.example.test",
          now,
        ),
      ),
      rejects(() =>
        validateUploadTicket(
          { ...ticket, expires_at: new Date(now - 1).toISOString() },
          "https://uploads.example.test",
          now,
        ),
      ),
      validateUploadTicket(ticket, "https://uploads.example.test", now) ===
        ticket.url,
    ];
  });
  expect(results).toEqual(Array(8).fill(true));
});

test("large PDF only confirms after direct PUT and server finalization; provider failure never finalizes", async ({
  page,
}) => {
  await fixture(page, "tutor");
  const calls = [];
  let providerFailure = false;
  await page.route("**/api/resources/4/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    calls.push({
      path,
      body: JSON.parse(route.request().postData() || "null"),
    });
    if (path.endsWith("/upload-intents"))
      return route.fulfill(
        response({
          intent_id: "11111111-1111-4111-8111-111111111111",
          url: "https://uploads.example.test/private/file?signature=fixture",
          expires_at: new Date(Date.now() + 240000).toISOString(),
        }),
      );
    return route.fulfill(
      response({
        id: 4,
        version: 2,
        byte_length: 3145729,
        mime_type: "application/pdf",
      }),
    );
  });
  await page.route("https://uploads.example.test/**", (route) => {
    expect(route.request().method()).toBe("PUT");
    expect(route.request().headers()["x-amz-checksum-sha256"]).toBe(
      Buffer.from(calls[0].body.sha256, "hex").toString("base64"),
    );
    expect(route.request().headers().cookie).toBeUndefined();
    expect(route.request().headers()["x-amz-checksum-sha256"]).toBe(
      createHash("sha256").update(Buffer.alloc(3 * 1024 * 1024 + 1)).digest("base64"),
    );
    return route.fulfill({ status: providerFailure ? 503 : 200, body: "" });
  });
  await page.goto("/#/dashboard/resources");
  const upload = () =>
    page.evaluate(async () => {
      const { uploadResourceFile } = await import("/src/api/resourceFiles.js");
      const form = new FormData();
      form.set(
        "file",
        new File([new Uint8Array(3 * 1024 * 1024 + 1)], "fixture.pdf", {
          type: "application/pdf",
        }),
      );
      try {
        return await uploadResourceFile(
          { id: 4, version: 1, type: "pdf" },
          form,
          { signal: new AbortController().signal, key: "fixture-idempotency" },
          "https://uploads.example.test",
        );
      } catch (e) {
        return { error: e.message };
      }
    });
  expect(await upload()).toEqual({
    id: 4,
    version: 2,
    byte_length: 3145729,
    mime_type: "application/pdf",
  });
  expect(calls.map((c) => c.path)).toEqual([
    "/api/resources/4/upload-intents",
    "/api/resources/4/upload-intents/11111111-1111-4111-8111-111111111111/finalize",
  ]);
  expect(calls[0].body).toMatchObject({ version: 1, byte_length: 3145729 });
  expect(calls[0].body.sha256).toMatch(/^[a-f0-9]{64}$/);
  calls.length = 0;
  providerFailure = true;
  expect((await upload()).error).toContain("No file attachment was confirmed");
  expect(calls).toHaveLength(1);
});

test("malformed 2xx booking replies preserve the draft and never confirm success", async ({
  page,
}) => {
  await fixture(page);
  let reply = { unexpected: "wrong shape" };
  await page.route("**/api/booking-requests", (route) =>
    route.request().method() === "POST"
      ? route.fulfill(response(reply))
      : route.fallback(),
  );
  await page.goto("/#/book");
  const form = page.getByRole("form", { name: "Request a tutoring session" });
  await form
    .getByRole("combobox", { name: "Subject", exact: true })
    .selectOption("1");
  await form
    .getByRole("combobox", { name: "Preferred Tutor", exact: true })
    .selectOption("3");
  await form.getByLabel("Preferred start").fill("2027-05-05T10:00");
  await form.getByLabel("Preferred end").fill("2027-05-05T11:00");
  await form.getByLabel("Learning goals").fill("Keep my actual draft");
  for (const value of [
    { unexpected: "wrong shape" },
    [],
    { id: 8, status: "scheduled" },
  ]) {
    reply = value;
    await form.getByRole("button", { name: "Send booking request" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "unexpected confirmation",
    );
    await expect(form.getByLabel("Learning goals")).toHaveValue(
      "Keep my actual draft",
    );
    await expect(
      page.getByText("The service confirmed this action.", { exact: true }),
    ).toHaveCount(0);
  }
  reply = { id: 8, status: "pending" };
  await form.getByRole("button", { name: "Send booking request" }).click();
  await expect(
    page.getByText("The service confirmed this action.", { exact: true }),
  ).toBeVisible();
});

test("per-operation confirmations reject arbitrary JSON and unapproved 204", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/#/book");
  const results = await page.evaluate(async () => {
    const { mutationConfirmation } = await import(
      "/src/api/mutationContracts.js"
    );
    const cases = [
      ["/booking-requests", "POST", {}],
      ["/admin/sessions", "POST", {}],
      ["/sessions/2/change-requests", "POST", {}],
      ["/admin/sessions/2/changes/3/resolve", "POST", { decision: "approve" }],
      ["/admin/sessions/2/complete", "POST", {}],
      ["/resources", "POST", {}],
      ["/resources/4", "PATCH", {}],
      ["/resources/4/files", "POST", {}],
      ["/resources/4/publish", "POST", {}],
      ["/admin/courses", "POST", {}],
      ["/admin/courses/8/start", "PATCH", {}],
      ["/admin/courses/8/launch", "POST", {}],
      ["/admin/units/9/tutors", "POST", { tutor_id: 3 }],
      ["/admin/units/9/enrolments", "POST", { student_id: 2 }],
      ["/notifications/6/read", "POST", {}],
      ["/conversations/5/read", "POST", {}],
      ["/conversations/5/messages", "POST", { body: "hi" }],
      ["/admin/announcements", "POST", {}],
    ];
    return cases.every(([path, method, body]) =>
      [{}, [], null, { id: 8 }].every((reply) => {
        try {
          mutationConfirmation(path, method, body, reply);
          return false;
        } catch {
          return true;
        }
      }),
    );
  });
  expect(results).toBe(true);
});

test("multipart retry keeps content identity; changed bytes generate a new identity", async ({
  page,
}) => {
  await fixture(page, "tutor");
  await page.goto("/#/dashboard/resources");
  await page.route("**/api/resources?**", (route) =>
    route.fulfill(
      response({
        items: [
          {
            id: 4,
            tutor_id: 2,
            title: "Owned draft",
            description: "Test",
            type: "pdf",
            status: "draft",
            version: 1,
          },
        ],
        total: 1,
        page: 1,
        limit: 12,
      }),
    ),
  );
  await page.reload();
  await page.getByRole("button", { name: "Open resource 4" }).click();
  const keys = [];
  let reject = true;
  await page.route("**/api/resources/4/files", (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    return route.fulfill(
      response(
        reject
          ? { error: { code: "UNAVAILABLE" } }
          : { id: 4, version: 2, byte_length: 8, mime_type: "application/pdf" },
        reject ? 503 : 200,
      ),
    );
  });
  const form = page.getByRole("form", { name: "Upload draft file" });
  await form.locator("input[type=file]").setInputFiles({
    name: "same.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-one"),
  });
  await form.getByRole("button", { name: "Upload file", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("unavailable");
  await form.getByRole("button", { name: "Upload file", exact: true }).click();
  await expect.poll(() => keys.length).toBe(2);
  expect(keys[1]).toBe(keys[0]);
  await expect(
    form.getByRole("button", { name: "Upload file", exact: true }),
  ).toBeEnabled();
  await form.locator("input[type=file]").setInputFiles({
    name: "same.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-two"),
  });
  reject = false;
  await form.getByRole("button", { name: "Upload file", exact: true }).click();
  await expect.poll(() => keys.length).toBe(3);
  expect(keys[2]).not.toBe(keys[1]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("lost finalization response retries the same intent and receipt without a second attachment", async ({
  page,
}) => {
  await fixture(page, "tutor");
  let begins = 0,
    puts = 0,
    finalizes = 0,
    attachments = 0;
  const keys = [];
  await page.route("**/api/resources/4/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    keys.push({ path, key: route.request().headers()["idempotency-key"] });
    if (path.endsWith("/upload-intents")) {
      begins++;
      return route.fulfill(
        response({
          intent_id: "11111111-1111-4111-8111-111111111111",
          url: "https://uploads.example.test/private/file",
          expires_at: new Date(Date.now() + 240000).toISOString(),
        }),
      );
    }
    finalizes++;
    if (finalizes === 1) {
      attachments++;
      return route.abort("failed");
    }
    return route.fulfill(
      response({
        id: 4,
        version: 2,
        byte_length: 3145729,
        mime_type: "application/pdf",
      }),
    );
  });
  await page.route("https://uploads.example.test/**", (route) => {
    puts++;
    return route.fulfill({ status: 200, body: "" });
  });
  await page.goto("/#/dashboard/resources");
  const result = await page.evaluate(async () => {
    const { uploadResourceFile } = await import("/src/api/resourceFiles.js");
    const form = new FormData();
    form.set(
      "file",
      new File([new Uint8Array(3145729)], "fixture.pdf", {
        type: "application/pdf",
      }),
    );
    const options = {
      signal: new AbortController().signal,
      key: "stable-upload",
      retry: {},
    };
    let error;
    try {
      await uploadResourceFile(
        { id: 4, version: 1, type: "pdf" },
        form,
        options,
        "https://uploads.example.test",
      );
    } catch (e) {
      error = e.message;
    }
    const success = await uploadResourceFile(
      { id: 4, version: 1, type: "pdf" },
      form,
      options,
      "https://uploads.example.test",
    );
    return { error, success };
  });
  expect(result.error).toContain("Finalization outcome is unconfirmed");
  expect(result.success.id).toBe(4);
  expect({ begins, puts, finalizes, attachments }).toEqual({
    begins: 1,
    puts: 1,
    finalizes: 2,
    attachments: 1,
  });
  expect(keys[1].key).toBe(keys[2].key);
  expect(keys[0].key).not.toBe(keys[1].key);
});

test("duration-only booking lists populate assignment times and support keyboard confirmation", async ({
  page,
}) => {
  const state = await fixture(page, "admin");
  await page.route("**/api/booking-requests", (route) =>
    route.request().method() === "GET"
      ? route.fulfill(
          response({
            items: [
              {
                id: 1,
                status: "pending",
                student_id: 2,
                subject_id: 1,
                starts_at: "2027-05-05T00:00:00Z",
                duration_minutes: 60,
                goals: "Duration contract",
              },
            ],
            total: 1,
            page: 1,
            limit: 12,
          }),
        )
      : route.fallback(),
  );
  await page.goto("/#/dashboard/sessions");
  const form = page.getByRole("form", { name: "Assign request 1" });
  const start = await form.getByLabel("Assigned start").inputValue(),
    end = await form.getByLabel("Assigned end").inputValue();
  expect(Date.parse(end) - Date.parse(start)).toBe(3600000);
  await form.getByLabel("Approved tutor ID").fill("3");
  const submit = form.getByRole("button", {
    name: "Assign tutor",
    exact: true,
  });
  await submit.focus();
  await page.keyboard.press("Enter");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Keep editing" })
    .press("Enter");
  await expect(submit).toBeFocused();
  expect(state.requests.filter((r) => r.method === "POST")).toHaveLength(0);
  await page.keyboard.press("Enter");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm action" })
    .press("Enter");
  await expect
    .poll(() =>
      state.requests.some(
        (r) => r.path === "/api/admin/sessions" && r.method === "POST",
      ),
    )
    .toBe(true);
  const body = JSON.parse(
    state.requests.find((r) => r.path === "/api/admin/sessions").body,
  );
  expect(Date.parse(body.ends_at) - Date.parse(body.starts_at)).toBe(3600000);
  const safe = await page.evaluate(async () => {
    const { bookingEnd } = await import("/src/api/bookings.js");
    const start = { starts_at: "2027-05-05T00:00:00Z" };
    return [
      bookingEnd({ ...start, duration_minutes: 0 }),
      bookingEnd({ ...start, duration_minutes: 1441 }),
      bookingEnd({ ...start, duration_minutes: 1.5 }),
      bookingEnd({ ...start, ends_at: "invalid", duration_minutes: 60 }),
      bookingEnd({ starts_at: "invalid", duration_minutes: 60 }),
    ].every((x) => x === undefined);
  });
  expect(safe).toBe(true);
});

test("administrator change resolution accepts the actual scheduling session response", async ({
  page,
}) => {
  const state = await fixture(page, "admin");
  await page.route("**/api/sessions", (route) =>
    route.fulfill(
      response({
        items: [
          {
            id: 2,
            status: "scheduled",
            student_id: 2,
            tutor_id: 3,
            subject_id: 1,
            version: 1,
            starts_at: "2027-05-05T00:00:00Z",
            ends_at: "2027-05-05T01:00:00Z",
            changes: [{ id: 9, kind: "cancel", status: "pending" }],
          },
        ],
        total: 1,
        page: 1,
        limit: 12,
      }),
    ),
  );
  await page.route("**/api/admin/sessions/2/changes/9/resolve", (route) =>
    route.fulfill(
      response({
        id: 2,
        request_id: 1,
        student_id: 2,
        tutor_id: 3,
        subject_id: 1,
        starts_at: "2027-05-05T00:00:00Z",
        ends_at: "2027-05-05T01:00:00Z",
        status: "cancelled",
        version: 2,
        attendance: null,
      }),
    ),
  );
  await page.goto("/#/dashboard/sessions");
  await page.getByRole("button", { name: "View session 2" }).click();
  const form = page.getByRole("form", { name: "Review change 9" });
  await form.getByLabel("Reason").fill("Accept cancellation");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm action" })
    .click();
  await expect(page.getByRole("form", { name: "Review change 9" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("alert")).toHaveCount(0);
  const rejected = await page.evaluate(async () => {
    const { mutationConfirmation } = await import(
      "/src/api/mutationContracts.js"
    );
    try {
      mutationConfirmation(
        "/admin/sessions/2/changes/9/resolve",
        "POST",
        { decision: "approve" },
        { id: 9, status: "approved" },
      );
      return false;
    } catch {
      return true;
    }
  });
  expect(rejected).toBe(true);
});

test("initial enrolment blocks known duplicates and fifth units before a request", async ({
  page,
}) => {
  const state = await fixture(page, "admin");
  await page.route("**/api/courses", (route) =>
    route.fulfill(
      response({
        items: [
          {
            id: 8,
            title: "Course fixture",
            code: "TEST",
            version: 1,
            status: "draft",
            units: [
              {
                id: 9,
                subject_id: 1,
                title: "Target unit",
                tutors: [],
                students: [
                  { id: 2, name: "Existing Student", active_count: 1 },
                ],
              },
              {
                id: 10,
                subject_id: 1,
                title: "Other unit",
                tutors: [],
                students: [
                  { id: 4, name: "At limit Student", active_count: 4 },
                ],
              },
            ],
          },
        ],
        total: 1,
        page: 1,
        limit: 12,
      }),
    ),
  );
  let enrolled = 0;
  await page.route("**/api/admin/units/9/enrolments", (route) => {
    enrolled++;
    return route.fulfill(
      response({ id: 11, unit_id: 9, student_id: 5, status: "active" }),
    );
  });
  await page.goto("/#/dashboard/courses");
  await page.getByRole("button", { name: "Manage course 8" }).click();
  const form = page.getByRole("form", { name: "Enrol Student in unit 9" }),
    input = form.getByLabel("Active verified Student ID");
  async function submit(id) {
    await input.fill(id);
    await form
      .getByRole("button", { name: "Enrol Student", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Confirm action" })
      .click();
  }
  await submit("2");
  await expect(page.getByRole("alert")).toContainText("already enrolled");
  expect(enrolled).toBe(0);
  await expect(input).toHaveValue("2");
  await submit("4");
  await expect(page.getByRole("alert")).toContainText("four active units");
  expect(enrolled).toBe(0);
  await submit("5");
  await expect.poll(() => enrolled).toBe(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("signed checksum contradiction blocks the PUT before sending file bytes", async ({
  page,
}) => {
  await fixture(page, "tutor");
  let puts = 0;
  await page.route("**/api/resources/4/upload-intents", (route) =>
    route.fulfill(
      response({
        intent_id: "11111111-1111-4111-8111-111111111111",
        url: "https://uploads.example.test/file",
        expires_at: new Date(Date.now() + 240000).toISOString(),
        headers: {
          "Content-Type": "application/pdf",
          "x-amz-checksum-sha256": "contradictory-checksum",
        },
      }),
    ),
  );
  await page.route("https://uploads.example.test/**", (route) => {
    puts++;
    return route.fulfill({ status: 200, body: "" });
  });
  await page.goto("/#/dashboard/resources");
  const error = await page.evaluate(async () => {
    const { uploadResourceFile } = await import("/src/api/resourceFiles.js");
    const form = new FormData();
    form.set(
      "file",
      new File([new Uint8Array(3145729)], "fixture.pdf", {
        type: "application/pdf",
      }),
    );
    try {
      await uploadResourceFile(
        { id: 4, version: 1, type: "pdf" },
        form,
        {
          signal: new AbortController().signal,
          key: "checksum-fixture",
          retry: {},
        },
        "https://uploads.example.test",
      );
      return null;
    } catch (e) {
      return e.message;
    }
  });
  expect(error).toContain("does not match");
  expect(puts).toBe(0);
});

test("default database-only upload scope blocks larger PDFs without a request", async ({
  page,
}) => {
  test.skip(
    !!process.env.VITE_RESOURCE_STORAGE_ORIGIN,
    "Checks the default database-only scope.",
  );
  const state = await fixture(page, "tutor");
  await page.route("**/api/resources?**", (route) =>
    route.fulfill(
      response({
        items: [
          {
            id: 4,
            tutor_id: 2,
            title: "Database PDF draft",
            description: "Synthetic scope check",
            type: "pdf",
            status: "draft",
            version: 1,
          },
        ],
        total: 1,
        page: 1,
        limit: 12,
      }),
    ),
  );
  await page.goto("/#/dashboard/resources");
  await page.getByRole("button", { name: "Open resource 4" }).click();
  const form = page.getByRole("form", { name: "Upload draft file" });
  await expect(form).toContainText("PDF (up to 3 MiB)");
  await form.locator("input[type=file]").setInputFiles({
    name: "too-large.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(3145729),
  });
  await form.getByRole("button", { name: "Upload file", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Larger PDF uploads are not enabled",
  );
  expect(
    state.requests.some(
      (r) => r.method === "POST" && r.path.includes("/resources/4/"),
    ),
  ).toBe(false);
  expect(
    await form.locator("input[type=file]").evaluate((el) => el.files[0].name),
  ).toBe("too-large.pdf");
});

test("protected downloads explain permission errors and recover on a verified file response", async ({
  page,
}) => {
  await fixture(page);
  await page.route("**/api/resources?**", (route) =>
    route.fulfill(
      response({
        items: [
          {
            id: 4,
            tutor_id: 3,
            title: "Protected lesson",
            description: "Synthetic download check",
            type: "pdf",
            status: "published",
            version: 2,
            file_id: 4,
          },
        ],
        total: 1,
        page: 1,
        limit: 12,
      }),
    ),
  );
  let allowed = false;
  await page.route("**/api/resources/4/files/4", (route) =>
    allowed
      ? route.fulfill({
          status: 200,
          contentType: "application/pdf",
          body: Buffer.from("%PDF-1.4\nFixture\n%%EOF\n"),
        })
      : route.fulfill(
          response(
            {
              error: {
                code: "NOT_FOUND",
                message: "internal detail must not be rendered",
              },
            },
            404,
          ),
        ),
  );
  await page.goto("/#/dashboard/resources");
  await page.getByRole("button", { name: "Open resource 4" }).click();
  const button = page.getByRole("button", {
    name: "Download authorised file",
    exact: true,
  });
  await button.click();
  await expect(page.getByRole("alert")).toContainText(
    "not available for your account",
  );
  await expect(
    page.getByText("internal detail must not be rendered"),
  ).toHaveCount(0);
  await expect(button).toBeEnabled();
  allowed = true;
  const started = page.waitForEvent("download");
  await button.click();
  expect((await started).suggestedFilename()).toBe("resource-4.pdf");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "Download started." }),
  ).toBeVisible();
});
