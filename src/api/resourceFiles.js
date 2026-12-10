// ST-44 proposed HTTP contract. Provider origin must be explicitly configured.
import { fileConfirmation } from "./mutationContracts.js";
import { learningRequest, identifier } from "./learning.js";
const SMALL = 3 * 1024 * 1024,
  LARGE = 20 * 1024 * 1024;
export function validateFile(file, type) {
  const allowed =
    type === "pdf"
      ? ["application/pdf"]
      : ["image/jpeg", "image/png", "image/webp"];
  if (!file?.size || !allowed.includes(file.type))
    throw new Error("Choose a non-empty declared PDF or still image.");
  if (file.size > (type === "pdf" ? LARGE : SMALL))
    throw new Error("PDFs must be at most 20 MB; still images at most 3 MB.");
}
export function validateUploadTicket(ticket, allowedOrigin, now = Date.now()) {
  let origin, url;
  try {
    origin = new URL(allowedOrigin);
    url = new URL(ticket?.url);
  } catch {
    throw new Error(
      "Private upload storage is unavailable or returned an invalid location.",
    );
  }
  if (
    origin.protocol !== "https:" ||
    origin.origin !== allowedOrigin ||
    url.origin !== origin.origin ||
    url.username ||
    url.password ||
    url.hash ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      ticket.intent_id,
    )
  )
    throw new Error(
      "The service returned an unsupported private upload location.",
    );
  const expiry = Date.parse(ticket.expires_at);
  if (!Number.isFinite(expiry) || expiry <= now || expiry > now + 301000)
    throw new Error(
      "The upload permission expired or has an invalid lifetime. Request a new upload.",
    );
  return url.href;
}
export async function uploadResourceFile(
  resource,
  form,
  { signal, key, retry = {} },
  allowedOrigin = import.meta.env.VITE_RESOURCE_STORAGE_ORIGIN,
) {
  const id = identifier(resource.id),
    version = identifier(resource.version),
    file = form.get("file");
  validateFile(file, resource.type);
  const confirmed = (result) => {
    fileConfirmation(result);
    if (
      Number(result.id) !== id ||
      Number(result.version) !== version + 1 ||
      (resource.type === "pdf" &&
        (result.mime_type !== "application/pdf" ||
          Number(result.byte_length) !== file.size)) ||
      (resource.type === "image" && result.mime_type !== "image/webp")
    )
      throw new Error(
        "File confirmation does not match this draft/version. Upload outcome is unconfirmed.",
      );
    return result;
  };
  if (file.size <= SMALL) {
    form.set("version", String(version));
    return confirmed(
      await learningRequest(`/resources/${id}/files`, {
        method: "POST",
        body: form,
        signal,
        key,
      }),
    );
  }
  // Fail before requesting a signed ticket when deployment is not configured.
  if (!allowedOrigin)
    throw new Error(
      "Large PDF storage is not configured. Your selected file has been kept.",
    );
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  const sha256 = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  const identity = JSON.stringify([id, version, file.size, sha256]);
  if (retry.uploadIdentity && retry.uploadIdentity !== identity)
    throw new Error(
      "The retained upload belongs to a different file/version. Start a separate upload.",
    );
  retry.uploadIdentity = identity;
  // Retain intent/stage across uncertain outcomes. Server must replay its receipt.
  if (retry.completed) return retry.completed;
  if (!retry.ticket)
    retry.ticket = await learningRequest(`/resources/${id}/upload-intents`, {
      method: "POST",
      body: { version, byte_length: file.size, sha256 },
      signal,
      key: `${key}:intent`,
    });
  const ticket = retry.ticket;
  // Signed-header logic adapted from Gaurav's ead806b combined integration.
  const checksum = btoa(String.fromCharCode(...new Uint8Array(hash)));
  if (
    ticket.headers &&
    ((ticket.headers["Content-Type"] &&
      ticket.headers["Content-Type"] !== "application/pdf") ||
      (ticket.headers["x-amz-checksum-sha256"] &&
        ticket.headers["x-amz-checksum-sha256"] !== checksum))
  )
    throw new Error("Upload permission does not match the selected file.");
  if (!retry.uploaded) {
    const url = validateUploadTicket(ticket, allowedOrigin);
    let response;
    try {
      response = await fetch(url, {
        method: "PUT",
        body: file,
        headers: {
          "Content-Type": "application/pdf",
          "x-amz-checksum-sha256": checksum,
        },
        credentials: "omit",
        redirect: "error",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(120000)])
          : AbortSignal.timeout(120000),
      });
    } catch {
      throw new Error(
        "Private upload outcome is unconfirmed. Retry the same upload; your file has been kept.",
      );
    }
    if (!response.ok)
      throw new Error(
        "Private storage rejected the upload. No file attachment was confirmed.",
      );
    retry.uploaded = true;
  }
  try {
    retry.completed = confirmed(
      await learningRequest(
        `/resources/${id}/upload-intents/${ticket.intent_id}/finalize`,
        { method: "POST", body: { version }, signal, key: `${key}:finalize` },
      ),
    );
    return retry.completed;
  } catch (e) {
    throw Object.assign(
      new Error(
        "Finalization outcome is unconfirmed. Retry to check the same upload; no new intent will be created.",
      ),
      { status: e.status, code: e.code },
    );
  }
}
