// Explicit synthetic HTTP-contract fixtures, NOT connected-backend acceptance.
import { test, expect } from "@playwright/test";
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
        response({ id: 8, status: "accepted", message: "Accepted" }),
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
