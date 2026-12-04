import { test, expect } from "@playwright/test";

const green = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGMUjQlgwAaYsIoOWgkAnBMA0R83ewMAAAAASUVORK5CYII=", "base64");
const blue = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGM09ithwAaYsIoOWgkAxEUBBfdI7ecAAAAASUVORK5CYII=", "base64");
const json = (status, body) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
async function fixture(page, role, photo = green) {
  const state = { account: { id: 1, role, name: "Photo Test Owner", email: "owner@example.test" }, photo, uploads: 0, paths: [] };
  await page.route("http://127.0.0.1:4173/api/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    state.paths.push(path);
    if (path === "/api/auth/me") return route.fulfill(json(200, { account: state.account }));
    if (path === "/api/subjects") return route.fulfill(json(200, [{ id: 1, name: "Mathematics" }]));
    if (path === "/api/profile") return route.fulfill(json(200, { ...state.account, status: "active", verified: true, subjects: [1], bio: "Synthetic", qualifications: "Synthetic", address: "Synthetic", timezone: "Australia/Sydney", photo: !!state.photo }));
    if (path === "/api/profile/photo" && request.method() === "POST") {
      state.uploads++;
      state.photo = request.postDataBuffer().includes(blue) ? blue : green;
      return route.fulfill(json(200, { message: "Photo updated." }));
    }
    if (path === "/api/profile/photo") return route.fulfill(state.photo
      ? { status: 200, contentType: "image/png", headers: { "Cache-Control": "no-store" }, body: state.photo }
      : json(404, { error: { code: "NOT_FOUND" } }));
    return route.fulfill(json(404, {}));
  });
  return state;
}
const sidebar = page => page.getByRole("complementary");
async function pixel(image) {
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
  return image.evaluate(img => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d"); context.drawImage(img, 0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
  });
}
async function upload(page, bytes) {
  await page.getByLabel("JPEG, PNG or WebP photo (up to 3 MB)").setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: bytes });
  await page.getByRole("button", { name: "Upload photo", exact: true }).click();
  await expect(page.getByText("Photo upload accepted by the service.").first()).toBeVisible();
}

for (const role of ["student", "tutor"]) test(`${role} sidebar loads the private photo and updates after replacement and reload`, async ({ page }) => {
  const state = await fixture(page, role);
  await page.goto("/#/dashboard");
  const image = sidebar(page).getByRole("img", { name: "Photo Test Owner" });
  expect(await pixel(image)).toEqual([21, 92, 80]);
  await expect(image).toHaveAttribute("src", /^\/api\/profile\/photo\?/);
  await page.getByRole("link", { name: "My profile", exact: true }).click();
  await upload(page, blue);
  await expect.poll(() => pixel(image)).toEqual([51, 78, 116]);
  expect(await pixel(page.locator(".portal-main").getByRole("img", { name: "Photo Test Owner" }))).toEqual([51, 78, 116]);
  await page.reload();
  expect(await pixel(image)).toEqual([51, 78, 116]);
  expect(state.uploads).toBe(1);
  expect(state.paths.some(path => /^\/api\/users\//.test(path))).toBe(false);
});

test("missing private photo falls back to initials and first upload refreshes the sidebar", async ({ page }) => {
  await fixture(page, "student", null);
  await page.goto("/#/dashboard/profile");
  await expect(sidebar(page).getByLabel("Photo Test Owner")).toHaveText("PT");
  await upload(page, green);
  expect(await pixel(sidebar(page).getByRole("img", { name: "Photo Test Owner" }))).toEqual([21, 92, 80]);
});

test("switching accounts clears the previous owner's sidebar photo", async ({ page }) => {
  const state = await fixture(page, "student");
  await page.goto("/#/dashboard");
  expect(await pixel(sidebar(page).getByRole("img", { name: "Photo Test Owner" }))).toEqual([21, 92, 80]);
  state.account = { ...state.account, id: 2, name: "Other Account" }; state.photo = null;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(sidebar(page).getByLabel("Other Account")).toHaveText("OA");
  await expect(sidebar(page).getByRole("img")).toHaveCount(0);
});

test("administrator initials do not request the student/tutor private photo service", async ({ page }) => {
  const state = await fixture(page, "admin");
  await page.goto("/#/dashboard");
  await expect(sidebar(page).getByLabel("Photo Test Owner")).toHaveText("PT");
  expect(state.paths.includes("/api/profile/photo")).toBe(false);
});
