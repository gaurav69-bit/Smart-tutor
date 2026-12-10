// Test-only fixture: actual Express runtime/SQLite; synthetic seeded accounts.
import { once } from "node:events";
import { createRequire } from "node:module";
export async function startWeek6Runtime(origin, { storage } = {}) {
  const require = createRequire(
    new URL("../../apps/api/package.json", import.meta.url),
  );
  const knex = require("knex");
  const { createApp } = await import("../../apps/api/src/app.js");
  const { migrateMySQL } = await import(
    "../../apps/api/src/mysql-migrations.js"
  );
  const { createWeek5Runtime } = await import(
    "../../apps/api/src/week5-runtime.js"
  );
  const { createSessionToken } = await import(
    "../../apps/api/src/auth/session-token.js"
  );
  const { hashPassword } = await import("../../apps/api/src/auth/password.js");
  const { createHash } = await import("node:crypto");
  const db = knex({
    client: "better-sqlite3",
    connection: { filename: ":memory:" },
    useNullAsDefault: true,
  });
  let server;
  try {
    await migrateMySQL(db);
    const now = Date.now(),
      actors = {},
      password = "SyntheticWeek6Password123!";
    const [subject] = await db("subjects").insert({
      name: "Synthetic Week Six Mathematics",
    });
    for (const [name, role] of [
      ["admin", "admin"],
      ["tutor", "tutor"],
      ["student", "student"],
      ["other", "student"],
    ]) {
      const [id] = await db("users").insert({
        name: "Synthetic " + name,
        email: name + "@week6-browser.example.test",
        role,
        approval_status: "approved",
        email_verified_at: new Date(now),
      });
      const token = createSessionToken();
      await db("sessions").insert({
        id: token.tokenHash,
        user_id: id,
        expires_at: new Date(token.expiresAt),
      });
      await db("account_secrets").insert({
        user_id: id,
        password_hash: await hashPassword(password),
      });
      actors[name] = { id, token: token.token, hash: token.tokenHash };
      if (role === "admin")
        await db("auth_tokens").insert({
          user_id: id,
          purpose: "admin_recent_auth",
          token_hash: createHash("sha256")
            .update("admin_recent_auth:" + token.tokenHash)
            .digest("hex"),
          created_at: new Date(now),
          expires_at: new Date(now + 300000),
        });
    }
    await db("profile_subjects").insert({
      user_id: actors.tutor.id,
      subject_id: subject,
    });
    const starts = now + 86400000,
      ends = starts + 3600000;
    await db("tutor_availability").insert({
      user_id: actors.tutor.id,
      starts_ms: starts - 3600000,
      ends_ms: ends + 86400000,
    });
    const runtime = createWeek5Runtime(
      db,
      {
        APP_URL: origin,
        OTP_HASH_SECRET: "synthetic-week6-browser-local-test-only-secret",
        WEEK6_ENABLED: "true",
      },
      { send: async () => ({ messageId: "synthetic-week6" }) },
    );
    if (storage) runtime.week6Integration.storage = storage;
    server = createApp(db, runtime).listen(3001, "127.0.0.1");
    await once(server, "listening");
    return {
      db,
      actors,
      subject,
      starts,
      ends,
      password,
      async signIn(context, name) {
        await context.addCookies([
          {
            name: "st_session",
            value: actors[name].token,
            url: origin,
            httpOnly: true,
            sameSite: "Lax",
          },
        ]);
      },
      async close() {
        await new Promise((resolve) => server.close(resolve));
        await db.destroy();
      },
    };
  } catch (e) {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.destroy();
    throw e;
  }
}
