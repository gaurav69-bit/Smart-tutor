// Real local runtime/API/SQLite. No new endpoint response fixtures or live provider.
import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { startWeek6Runtime } from "./week6-runtime.js";
const hasBackend = existsSync(
  new URL("../../apps/api/src/week6-http-routes.js", import.meta.url),
);
test.skip(
  !hasBackend,
  "Requires the explicitly pinned combined Week 6 backend integration job.",
);
const sharp = createRequire(
  new URL("../../apps/api/package.json", import.meta.url),
)("sharp");
async function confirm(page, form, button = "Save") {
  await form.getByRole("button", { name: button, exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm action", exact: true })
    .click();
}
for (const width of [390, 768, 1440])
  test(`Week 6 actual-runtime booking/assignment/change and resources at ${width}px`, async ({
    browser,
    baseURL,
  }, info) => {
    test.setTimeout(120000);
    const runtime = await startWeek6Runtime(baseURL),
      contexts = [];
    const tab = async (role) => {
      const context = await browser.newContext({
        baseURL,
        viewport: { width, height: 1100 },
        timezoneId: width === 390 ? "Australia/Sydney" : "UTC",
      });
      contexts.push(context);
      await runtime.signIn(context, role);
      return context.newPage();
    };
    const errors = [];
    try {
      const student = await tab("student"),
        tutor = await tab("tutor"),
        admin = await tab("admin"),
        other = await tab("other");
      for (const p of [student, tutor, admin, other])
        p.on("pageerror", (e) => errors.push(e.message));
      await student.goto("/#/book");
      const booking = student.getByRole("form", {
        name: "Request a tutoring session",
      });
      await booking
        .getByRole("combobox", { name: "Subject", exact: true })
        .selectOption(String(runtime.subject));
      await booking
        .getByRole("combobox", { name: "Preferred Tutor", exact: true })
        .selectOption(String(runtime.actors.tutor.id));
      // datetime-local values use the browser device timezone, converted by the UI.
      const local = (n) =>
        student.evaluate((value) => {
          const date = new Date(value);
          return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16);
        }, n);
      await booking
        .getByLabel("Preferred start")
        .fill(await local(runtime.starts));
      await booking.getByLabel("Preferred end").fill(await local(runtime.ends));
      await booking
        .getByLabel("Learning goals")
        .fill("Actual API algebra request");
      await booking
        .getByRole("button", { name: "Send booking request", exact: true })
        .click();
      await expect(
        student.getByText("The service confirmed this action.", {
          exact: true,
        }),
      ).toBeVisible();
      const requests = await runtime.db("booking_requests");
      expect(requests).toHaveLength(1);
      const request = requests[0];
      expect(request.student_id).toBe(runtime.actors.student.id);
      expect(request.status).toBe("pending");
      await other.goto("/#/dashboard/sessions");
      await expect(
        other.getByRole("heading", {
          name: `Request #${request.id}`,
          exact: true,
        }),
      ).toHaveCount(0);
      await admin.goto("/#/dashboard/sessions");
      const assignment = admin.getByRole("form", {
        name: `Assign request ${request.id}`,
      });
      await assignment
        .getByLabel("Approved tutor ID")
        .fill(String(runtime.actors.tutor.id));
      await confirm(admin, assignment, "Assign tutor");
      await expect(assignment).toHaveCount(0);
      const session = await runtime.db("tutoring_sessions").first();
      expect(session.status).toBe("scheduled");
      await tutor.goto("/#/dashboard/sessions");
      await expect(
        tutor.getByRole("button", {
          name: `View session ${session.id}`,
          exact: true,
        }),
      ).toBeVisible();
      await student.goto("/#/dashboard/sessions");
      await student
        .getByRole("button", {
          name: `View session ${session.id}`,
          exact: true,
        })
        .click();
      const reschedule = student.getByRole("form", {
        name: "Request rescheduling",
      });
      await reschedule
        .getByLabel("New start")
        .fill(await local(runtime.starts + 3600000));
      await reschedule
        .getByLabel("New end")
        .fill(await local(runtime.ends + 3600000));
      await reschedule.getByLabel("Reason").fill("Actual API reschedule");
      await confirm(student, reschedule);
      await expect(reschedule).toHaveCount(0);
      const rescheduling = await runtime
        .db("session_change_requests")
        .where({ status: "pending" })
        .first();
      await admin.reload();
      await admin
        .getByRole("button", {
          name: `View session ${session.id}`,
          exact: true,
        })
        .click();
      const resolveTime = admin.getByRole("form", {
        name: `Review change ${rescheduling.id}`,
      });
      await resolveTime.getByLabel("Reason").fill("Actual reschedule approval");
      await confirm(admin, resolveTime);
      await expect(resolveTime).toHaveCount(0);
      expect(
        (
          await runtime
            .db("tutoring_sessions")
            .where({ id: session.id })
            .first()
        ).version,
      ).toBe(2);
      await student.reload();
      await student
        .getByRole("button", {
          name: `View session ${session.id}`,
          exact: true,
        })
        .click();
      const cancellation = student.getByRole("form", {
        name: "Request cancellation",
      });
      await cancellation.getByLabel("Reason").fill("Actual API cancellation");
      await confirm(student, cancellation);
      await expect(cancellation).toHaveCount(0);
      const change = await runtime
        .db("session_change_requests")
        .where({ status: "pending" })
        .first();
      expect(change.status).toBe("pending");
      await admin.reload();
      await admin
        .getByRole("button", {
          name: `View session ${session.id}`,
          exact: true,
        })
        .click();
      const review = admin.getByRole("form", {
        name: `Review change ${change.id}`,
      });
      await review.getByLabel("Reason").fill("Actual administrator review");
      await confirm(admin, review);
      await expect(review).toHaveCount(0);
      expect((await runtime.db("tutoring_sessions").first()).status).toBe(
        "cancelled",
      );
      await student.reload();
      await expect(student.getByText(/cancelled · Tutor/)).toBeVisible();
      await student.screenshot({
        path: info.outputPath(`student-cancelled-${width}.png`),
        fullPage: true,
      });
      // Seed a historical scheduled session to exercise the real completion UI/API.
      // This fixture is not presented as a booking created through a past-date request.
      const pastStart = Date.now() - 7200000,
        pastEnd = Date.now() - 3600000;
      const [pastRequest] = await runtime.db("booking_requests").insert({
        student_id: runtime.actors.student.id,
        preferred_tutor_id: runtime.actors.tutor.id,
        subject_id: runtime.subject,
        starts_ms: pastStart,
        ends_ms: pastEnd,
        goals: "Synthetic historical fixture",
        status: "assigned",
        created_ms: pastStart,
      });
      const [pastId] = await runtime.db("tutoring_sessions").insert({
        request_id: pastRequest,
        student_id: runtime.actors.student.id,
        tutor_id: runtime.actors.tutor.id,
        subject_id: runtime.subject,
        starts_ms: pastStart,
        ends_ms: pastEnd,
        status: "scheduled",
        version: 1,
      });
      await admin.reload();
      await admin
        .getByRole("button", { name: `View session ${pastId}`, exact: true })
        .click();
      const complete = admin.getByRole("form", { name: "Complete session" });
      await complete
        .getByLabel("Reason")
        .fill("Actual historical session completion");
      await confirm(admin, complete);
      await expect(complete).toHaveCount(0);
      expect(
        (await runtime.db("tutoring_sessions").where({ id: pastId }).first())
          .status,
      ).toBe("completed");
      await tutor.goto("/#/dashboard/resources");
      const draft = tutor.getByRole("form", { name: "Create resource draft" });
      await draft
        .getByLabel("Title", { exact: true })
        .fill("Actual API image lesson");
      await draft
        .getByLabel("Description", { exact: true })
        .fill("Synthetic local resource with real persistence");
      await draft
        .getByLabel("Subject ID", { exact: true })
        .fill(String(runtime.subject));
      await draft
        .getByRole("combobox", { name: "File type", exact: true })
        .selectOption("image");
      await draft
        .getByRole("button", { name: "Create draft", exact: true })
        .click();
      await expect(
        tutor.getByText("The service confirmed this action.", { exact: true }),
      ).toBeVisible();
      const resource = await runtime.db("learning_resources").first();
      expect(resource.status).toBe("draft");
      const filters = tutor.getByRole("form", { name: "Filter resources" });
      await filters.getByLabel("Collection").selectOption("own");
      await filters.getByRole("button", { name: "Apply filters" }).click();
      await tutor
        .getByRole("button", {
          name: `Open resource ${resource.id}`,
          exact: true,
        })
        .click();
      const png = await sharp({
        create: { width: 32, height: 32, channels: 3, background: "#456789" },
      })
        .png()
        .toBuffer();
      let dropped = false;
      // Actual server commits; only the first response is deliberately lost.
      await tutor.route(
        `**/api/resources/${resource.id}/files`,
        async (route) => {
          if (!dropped) {
            dropped = true;
            const response = await route.fetch();
            expect(response.status()).toBe(200);
            await route.abort("failed");
          } else await route.continue();
        },
      );
      const upload = tutor.getByRole("form", { name: "Upload draft file" });
      await upload.locator("input[type=file]").setInputFiles({
        name: "synthetic.png",
        mimeType: "image/png",
        buffer: png,
      });
      await upload
        .getByRole("button", { name: "Upload file", exact: true })
        .click();
      await expect(tutor.getByRole("alert")).toBeVisible();
      expect((await runtime.db("resource_files")).length).toBe(1);
      await upload
        .getByRole("button", { name: "Upload file", exact: true })
        .click();
      await expect(upload).toHaveCount(0);
      expect((await runtime.db("resource_files")).length).toBe(1);
      expect((await runtime.db("learning_resources").first()).version).toBe(2);
      const before = await student.request.get(
        `/api/resources/${resource.id}/files/${resource.id}`,
      );
      expect(before.status()).toBe(404);
      await tutor
        .getByRole("button", {
          name: `Open resource ${resource.id}`,
          exact: true,
        })
        .click();
      await confirm(
        tutor,
        tutor.getByRole("form", { name: "Publish draft" }),
        "Publish validated file",
      );
      await expect(
        tutor.getByRole("form", { name: "Publish draft" }),
      ).toHaveCount(0);
      await tutor.reload();
      await expect(
        tutor.getByRole("heading", {
          name: "Actual API image lesson",
          exact: true,
        }),
      ).toBeVisible();
      // Current candidate published-account policy only; final entitlement policy is pending.
      await student.goto("/#/dashboard/resources");
      await student
        .getByRole("button", {
          name: `Open resource ${resource.id}`,
          exact: true,
        })
        .click();
      const file = await student.request.get(
        `/api/resources/${resource.id}/files/${resource.id}`,
      );
      expect(file.status()).toBe(200);
      expect(file.headers()["content-type"]).toContain("image/webp");
      expect(file.headers()["cache-control"]).toBe("no-store");
      const downloadStarted = student.waitForEvent("download");
      await student
        .getByRole("button", { name: "Download authorised file", exact: true })
        .click();
      const downloaded = await downloadStarted;
      await downloaded.saveAs(
        info.outputPath(`authorised-resource-${width}.webp`),
      );
      expect(downloaded.suggestedFilename()).toBe(
        `resource-${resource.id}.webp`,
      );
      await expect(
        student.getByRole("status").filter({ hasText: "Download started." }),
      ).toBeVisible();
      await other.goto("/#/dashboard/resources");
      await other
        .getByRole("button", {
          name: `Open resource ${resource.id}`,
          exact: true,
        })
        .click();
      await other
        .getByRole("button", { name: "Download authorised file", exact: true })
        .click();
      await expect(other.getByRole("alert")).toContainText(
        "not available for your account",
      );

      await student.screenshot({
        path: info.outputPath(`resource-published-${width}.png`),
        fullPage: true,
      });
      for (const p of [student, tutor, admin])
        expect(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
      await runtime
        .db("sessions")
        .where({ id: runtime.actors.other.hash })
        .update({ revoked_at: new Date() });
      const denied = await other.request.get("/api/resources");
      expect([401, 403]).toContain(denied.status());
      expect(errors).toEqual([]);
    } finally {
      for (const c of contexts) await c.close();
      await runtime.close();
    }
  });

// Adapted classic-PDF fixture construction from the backend PDF inspector tests.
function passiveLargePdf() {
  const stream = "q Q\n" + " ".repeat(3 * 1024 * 1024 + 1024);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let source = "%PDF-1.4\n";
  const offsets = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(source));
    source += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const x = Buffer.byteLength(source);
  source +=
    "xref\n0 5\n0000000000 65535 f \n" +
    offsets.map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("") +
    `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(source);
}
test("Week 6 real finalization response loss replays one large PDF attachment (simulated provider only)", async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(120000);
  test.skip(
    !process.env.VITE_RESOURCE_STORAGE_ORIGIN,
    "Deferred large-PDF provider regression requires an explicit synthetic test origin.",
  );
  const { createHash } = await import("node:crypto");
  const objects = new Map();
  let promoted = 0,
    put = 0;
  const tickets = [];
  const storage = {
    signPut: async (a) => {
      tickets.push(a);
      return {
        url: "https://uploads.example.test/" + a.key,
        headers: {
          "Content-Type": a.mime,
          "x-amz-checksum-sha256": Buffer.from(a.sha256, "hex").toString(
            "base64",
          ),
        },
      };
    },
    readBounded: async ({ key, maxBytes }) => {
      const bytes = objects.get(key);
      if (!bytes || bytes.length > maxBytes)
        throw Error("Missing simulated object");
      return bytes;
    },
    putPrivate: async ({ key, data }) => {
      promoted++;
      objects.set(key, Buffer.from(data));
    },
    signGet: async () => "https://uploads.example.test/authorised-download",
    remove: async ({ key }) => objects.delete(key),
  };
  const runtime = await startWeek6Runtime(baseURL, { storage }),
    context = await browser.newContext({
      baseURL,
      viewport: { width: 768, height: 1100 },
    });
  try {
    await runtime.signIn(context, "tutor");
    const page = await context.newPage();
    const bytes = passiveLargePdf();
    await page.route("https://uploads.example.test/**", async (route) => {
      put++;
      expect(route.request().headers()["x-amz-checksum-sha256"]).toBe(
        createHash("sha256").update(bytes).digest("base64"),
      );
      expect(route.request().headers().cookie).toBeUndefined();
      objects.set(
        new URL(route.request().url()).pathname.slice(1),
        route.request().postDataBuffer(),
      );
      await route.fulfill({ status: 200, body: "" });
    });
    await page.goto("/#/dashboard/resources");
    const draft = page.getByRole("form", { name: "Create resource draft" });
    await draft.getByLabel("Title", { exact: true }).fill("Actual API PDF");
    await draft
      .getByLabel("Description", { exact: true })
      .fill("Real hashing and PDF gate with simulated provider");
    await draft
      .getByLabel("Subject ID", { exact: true })
      .fill(String(runtime.subject));
    await draft
      .getByRole("button", { name: "Create draft", exact: true })
      .click();
    await expect(
      page.getByText("The service confirmed this action.", { exact: true }),
    ).toBeVisible();
    const resource = await runtime.db("learning_resources").first();
    const filters = page.getByRole("form", { name: "Filter resources" });
    await filters.getByLabel("Collection").selectOption("own");
    await filters.getByRole("button", { name: "Apply filters" }).click();
    await page
      .getByRole("button", {
        name: `Open resource ${resource.id}`,
        exact: true,
      })
      .click();
    let lost = false;
    const receipts = [];
    await page.route(
      `**/api/resources/${resource.id}/upload-intents/*/finalize`,
      async (route) => {
        receipts.push(route.request().headers()["idempotency-key"]);
        if (!lost) {
          lost = true;
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          await route.abort("failed");
        } else await route.continue();
      },
    );
    const upload = page.getByRole("form", { name: "Upload draft file" });
    await upload.locator("input[type=file]").setInputFiles({
      name: "passive-large.pdf",
      mimeType: "application/pdf",
      buffer: bytes,
    });
    await upload
      .getByRole("button", { name: "Upload file", exact: true })
      .click();
    await expect(page.getByRole("alert")).toContainText(
      "Finalization outcome is unconfirmed",
    );
    expect(promoted).toBe(1);
    await upload
      .getByRole("button", { name: "Upload file", exact: true })
      .click();
    await expect(upload).toHaveCount(0);
    expect(receipts).toHaveLength(2);
    expect(receipts[1]).toBe(receipts[0]);
    expect(tickets).toHaveLength(1);
    expect(put).toBe(1);
    expect(promoted).toBe(1);
    expect(
      await runtime.db("resource_files").where({ resource_id: resource.id }),
    ).toHaveLength(1);
    expect(
      (
        await runtime
          .db("resource_upload_intents")
          .where({ resource_id: resource.id })
          .first()
      ).status,
    ).toBe("completed");
    await page.screenshot({
      path: info.outputPath("real-api-large-pdf-replay-simulated-provider.png"),
      fullPage: true,
    });
  } finally {
    await context.close();
    await runtime.close();
  }
});
