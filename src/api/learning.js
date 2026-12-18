// Shared learning HTTP boundary. Week 7 services still require backend integration.
import { useCallback, useEffect, useState } from "react";
import { apiBase } from "./services.js";

export function identifier(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1)
    throw new Error("Choose a valid record.");
  return id;
}
export const localTime = (value) =>
  value && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat("en-AU", {
        timeZone: "Australia/Sydney",
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value))
    : "Time not supplied";
export const deviceTime = (value) => {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
};
export function instant(value) {
  // A datetime-local control is interpreted in the device timezone, displayed beside the form.
  if (!value || !Number.isFinite(Date.parse(value)))
    throw new Error("Choose a valid date and time.");
  return new Date(value).toISOString();
}
export async function learningRequest(
  path,
  { method = "GET", body, signal, key } = {},
) {
  const form = body instanceof FormData;
  const response = await fetch(`${apiBase}${path}`, {
    method,
    credentials: "include",
    headers: {
      Accept: "application/json",
      ...(!form && body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  });
  const data =
    response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      {
        400: "Check the form values. Your draft has been kept.",
        401: "Your session expired. Sign in again.",
        403: "You do not have permission, or a recent identity check is required.",
        404: "This service or record is unavailable. No change was confirmed.",
        409: "The record changed, a limit was reached, or the request conflicts. Refresh the list before retrying.",
        413: "The selected file exceeds the service limit.",
        415: "Choose a supported PDF or still image.",
        422: "The service rejected these values.",
        428: "Confirm your identity and submit the action again.",
        429: "Too many requests. Please wait before retrying.",
        503: "The service is unavailable. Your draft has been kept.",
      }[response.status] || "The service could not complete this request.";
    throw Object.assign(new Error(message), {
      status: response.status,
      code: data?.error?.code,
    });
  }
  if (response.status !== 204 && (!data || typeof data !== "object"))
    throw new Error(
      "The service returned an unexpected response. No success was confirmed.",
    );
  return data;
}
export function listResult(data) {
  if (
    !Array.isArray(data?.items) ||
    !data.items.every(
      (x) =>
        x &&
        typeof x === "object" &&
        Number.isSafeInteger(Number(x.id)) &&
        Number(x.id) > 0,
    )
  )
    throw new Error("The service returned an unexpected list.");
  for (const row of data.items) {
    for (const key of [
      "title",
      "body",
      "name",
      "description",
      "status",
      "goals",
      "code",
      "sender_name",
      "type",
      "difficulty",
      "starts_at",
      "ends_at",
      "created_at",
      "read_at",
    ]) {
      if (
        row[key] !== undefined &&
        row[key] !== null &&
        typeof row[key] !== "string"
      )
        throw new Error("The service returned invalid record details.");
    }
    for (const key of ["units", "tutors", "students", "changes"])
      if (
        row[key] !== undefined &&
        (!Array.isArray(row[key]) ||
          row[key].some((x) => !x || typeof x !== "object"))
      )
        throw new Error("The service returned invalid related records.");
      else if (row[key] !== undefined) listResult({ items: row[key] });
  }
  return data;
}
export function useLearning(path, { poll = false } = {}) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState({ loading: true, data: null, error: "", stale: false, errorStatus: null });
  const reload = useCallback(() => setRevision((x) => x + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    let keepPolling = true;
    setState({ loading: true, data: null, error: "", stale: false, errorStatus: null });
    async function read() {
      try {
        const data = listResult(
          await learningRequest(path, { signal: controller.signal }),
        );
        if (!controller.signal.aborted)
          setState({ loading: false, data, error: "", stale: false, errorStatus: null });
      } catch (error) {
        if (!controller.signal.aborted) {
          const accessLost = [401, 403, 404].includes(error.status);
          // A revoked/expired session must clear protected records and stop polling.
          // Transient failures can retain the last successful snapshot, visibly stale.
          keepPolling = !accessLost;
          setState((previous) => {
            const data = poll && !accessLost ? previous.data : null;
            return {
              loading: false,
              data,
              stale: Boolean(data),
              errorStatus: error.status || null,
              error: error.message || "Unable to reach the service.",
            };
          });
        }
      } finally {
        // Schedule after completion; no overlapping requests or detached polling.
        if (poll && keepPolling && !controller.signal.aborted) timer = setTimeout(read, 5000);
      }
    }
    read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, revision, poll]);
  return { ...state, reload };
}
