// Proposed per-operation HTTP confirmations; never treat arbitrary JSON as success.
const id = (x) =>
  (typeof x === "number" || (typeof x === "string" && /^[1-9]\d*$/.test(x))) &&
  Number.isSafeInteger(Number(x)) &&
  Number(x) > 0;
const date = (x) => typeof x === "string" && Number.isFinite(Date.parse(x));
const record = (r) =>
  r && typeof r === "object" && !Array.isArray(r) && id(r.id);
export function fileConfirmation(r) {
  if (
    !record(r) ||
    !id(r.version) ||
    !id(r.byte_length) ||
    !["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(
      r.mime_type,
    )
  )
    throw new Error(
      "Invalid file confirmation. Upload outcome is unconfirmed; retry the same upload.",
    );
  return r;
}
export function mutationConfirmation(path, method, body, r) {
  const state = (states, expected) =>
    record(r) &&
    states.includes(r.status) &&
    (!expected || Number(r.id) === Number(expected));
  let m,
    valid = false;
  if (path === "/booking-requests") valid = state(["pending"]);
  else if ((m = path.match(/^\/booking-requests\/(\d+)\/withdraw$/)))
    valid = r === null || state(["withdrawn"], m[1]);
  else if (path === "/admin/sessions") valid = state(["scheduled"]);
  else if (/^\/sessions\/\d+\/change-requests$/.test(path))
    valid = state(["pending"]);
  else if (
    (m = path.match(/^\/admin\/sessions\/(\d+)\/changes\/\d+\/resolve$/))
  )
    valid =
      state(
        body.decision === "approve"
          ? ["scheduled", "cancelled"]
          : ["scheduled"],
        m[1],
      ) && id(r.version);
  else if ((m = path.match(/^\/admin\/sessions\/(\d+)\/complete$/)))
    valid = state(["completed"], m[1]);
  else if (/^\/resources\/\d+\/files$/.test(path)) {
    fileConfirmation(r);
    return;
  } else if (path === "/resources") valid = state(["draft"]) && id(r.version);
  else if ((m = path.match(/^\/resources\/(\d+)(\/publish)?$/)))
    valid =
      method === "DELETE"
        ? r === null || state(["deleted"], m[1])
        : state(m[2] ? ["published"] : ["draft", "published"], m[1]) &&
          id(r.version);
  else if (path === "/admin/courses") valid = state(["draft"]) && id(r.version);
  else if ((m = path.match(/^\/admin\/courses\/(\d+)\/(start|launch)$/)))
    valid =
      state(m[2] === "launch" ? ["launched"] : ["draft", "launched"], m[1]) &&
      id(r.version);
  else if ((m = path.match(/^\/admin\/units\/(\d+)\/tutors$/)))
    valid =
      record(r) &&
      Number(r.unit_id) === Number(m[1]) &&
      Number(r.tutor_id) === Number(body.tutor_id);
  else if ((m = path.match(/^\/admin\/units\/(\d+)\/enrolments$/)))
    valid =
      state(["active"]) &&
      Number(r.unit_id) === Number(m[1]) &&
      Number(r.student_id) === Number(body.student_id);
  else if ((m = path.match(/^\/notifications\/(\d+)\/read$/)))
    valid = record(r) && Number(r.id) === Number(m[1]) && date(r.read_at);
  else if ((m = path.match(/^\/conversations\/(\d+)\/read$/)))
    valid =
      r &&
      !Array.isArray(r) &&
      Number(r.conversation_id) === Number(m[1]) &&
      date(r.read_at);
  else if (/^\/conversations\/\d+\/messages$/.test(path))
    valid =
      record(r) &&
      r.body === body.body &&
      id(r.sender_id) &&
      date(r.created_at);
  else if (path === "/admin/announcements")
    valid =
      record(r) &&
      typeof r.title === "string" &&
      r.title.length > 0 &&
      typeof r.body === "string" &&
      r.body.length > 0 &&
      ["all", "student", "tutor"].includes(r.audience) &&
      r.title === body.title &&
      r.body === body.body &&
      r.audience === body.audience;
  if (!valid)
    throw new Error(
      "The service returned an unexpected confirmation. Your draft has been kept; the action outcome is unconfirmed.",
    );
}
export async function mutationDigest(body) {
  if (!(body instanceof FormData)) return JSON.stringify(body);
  const entries = [];
  for (const [name, value] of body) {
    if (value instanceof Blob) {
      const hash = await crypto.subtle.digest(
        "SHA-256",
        await value.arrayBuffer(),
      );
      entries.push([
        name,
        {
          name: value.name,
          type: value.type,
          size: value.size,
          sha256: Array.from(new Uint8Array(hash), (b) =>
            b.toString(16).padStart(2, "0"),
          ).join(""),
        },
      ]);
    } else entries.push([name, value]);
  }
  return JSON.stringify(entries);
}
