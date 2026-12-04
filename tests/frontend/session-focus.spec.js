import { test, expect } from "@playwright/test";

const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1cAAAAASUVORK5CYII=", "base64");
const json = (status, body) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
async function fixture(page, role = "student") {
  const state = { account: { id: 1, name: "Focus Test Owner", email: "focus@example.test", role }, uploads: 0, photo: false, meStatus: 200, hold: false };
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = new Promise(resolve => { started = resolve; });
  await page.route("http://127.0.0.1:4173/api/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path === "/api/auth/me") {
      if (state.hold) { started(); await gate; }
      return route.fulfill(json(state.meStatus, state.meStatus === 200 ? { account: state.account } : {}));
    }
    if (path === "/api/subjects") return route.fulfill(json(200, [{ id: 1, name: "Mathematics" }]));
    if (path === "/api/profile") return route.fulfill(json(200, {
      ...state.account, verified: true, status: "active", subjects: [1], timezone: "Australia/Sydney",
      bio: "Saved profile", address: "Synthetic address", qualifications: "Synthetic qualification", photo: state.photo,
    }));
    if (path === "/api/profile/photo" && req.method() === "POST") {
      state.uploads++; state.photo = true;
      expect(req.headers()["content-type"]).toContain("multipart/form-data;");
      expect(req.postDataBuffer().includes(image)).toBe(true);
      return route.fulfill(json(200, { message: "Photo updated." }));
    }
    if (path === "/api/profile/photo") return route.fulfill({ status: 200, contentType: "image/png", body: image });
    return route.fulfill(json(404, {}));
  });
  await page.goto("/#/dashboard/profile");
  const input = page.getByLabel("JPEG, PNG or WebP photo (up to 3 MB)");
  await expect(input).toBeVisible();
  await input.setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: image });
  return { state, input, release, pending };
}

for (const role of ["student", "tutor"]) test(`${role} file selection and draft survive focus session revalidation`, async ({ page }) => {
  const { state, input, release, pending } = await fixture(page, role);
  await page.getByRole("textbox", { name: /^About you/ }).fill("Unsaved owner draft");
  state.hold = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await pending;
  try {
    // Native file pickers return focus to the browser. Keep the selected file
    // and edit form mounted, but block actions until the session is confirmed.
    await expect(input).toHaveCount(1);
    expect(await input.evaluate(el => el.files[0]?.name)).toBe("synthetic.png");
    await expect(page.getByRole("textbox", { name: /^About you/ })).toHaveValue("Unsaved owner draft");
    await expect(page.getByRole("form", { name: "Upload profile photo" }).locator("xpath=ancestor::*[@inert]")).toHaveCount(1);
  } finally { release(); }
  await expect(page.locator("[inert]")).toHaveCount(0);
  expect(await input.evaluate(el => el.files[0]?.name)).toBe("synthetic.png");
  await page.getByRole("button", { name: "Upload photo", exact: true }).click();
  await expect(page.getByText("Photo upload accepted by the service.").first()).toBeVisible();
  expect(state.uploads).toBe(1);
});

for (const status of [401, 503]) test(`focus session refusal ${status} removes the selected private file and protected page`, async ({ page }) => {
  const { state, input, release, pending } = await fixture(page);
  state.hold = true; state.meStatus = status;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await pending; release();
  await expect(input).toHaveCount(0);
  if (status === 401) await expect(page).toHaveURL(/#\/login$/);
  else await expect(page.getByRole("heading", { name: "Account services unavailable" })).toBeVisible();
  expect(state.uploads).toBe(0);
});

test("a different account confirmed on focus cannot inherit the selected photo or draft", async ({ page }) => {
  const { state, input, release, pending } = await fixture(page);
  await page.getByRole("textbox", { name: /^About you/ }).fill("Original owner private draft");
  state.hold = true;
  state.account = { ...state.account, id: 2, name: "Other Test Owner" };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await pending; release();
  await expect(page.getByLabel("Full name", { exact: true })).toHaveValue("Other Test Owner");
  await expect(page.getByRole("textbox", { name: /^About you/ })).toHaveValue("Saved profile");
  expect(await input.evaluate(el => el.files.length)).toBe(0);
  expect(state.uploads).toBe(0);
});
