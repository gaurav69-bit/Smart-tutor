import React, { useEffect, useRef, useState } from "react";
import { apiBase } from "../api/services.js";
import { identifier } from "../api/learning.js";
const maximumBytes = 3 * 1024 * 1024;
const extensions = {
  "application/pdf": "pdf",
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
};
export default function ResourceDownload({ resourceId, fileId }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const request = useRef(null),
    locked = useRef(false),
    url = useRef(null),
    timer = useRef(null);
  const release = () => {
    clearTimeout(timer.current);
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
  };
  useEffect(
    () => () => {
      request.current?.abort();
      release();
    },
    [],
  );
  async function download() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    release();
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch(
        `${apiBase}/resources/${identifier(resourceId)}/files/${identifier(fileId)}`,
        {
          credentials: "include",
          redirect: "error",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(15000),
          ]),
        },
      );
      if (!response.ok)
        throw new Error(
          response.status === 401
            ? "Your session expired. Sign in again."
            : [403, 404].includes(response.status)
              ? "This file is not available for your account. Check your subject assignment."
              : response.status === 429
                ? "Too many download requests. Wait before retrying."
                : "The download service is unavailable. Try again.",
        );
      const mime = response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase();
      if (!extensions[mime])
        throw new Error("The service returned an unsupported file.");
      if (Number(response.headers.get("content-length")) > maximumBytes)
        throw new Error("Only files up to 3 MiB are enabled.");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("The download could not be read.");
      const chunks = [];
      let length = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > maximumBytes) {
            await reader.cancel();
            throw new Error("Only files up to 3 MiB are enabled.");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      if (!length) throw new Error("The service returned an empty file.");
      if (controller.signal.aborted) return;
      url.current = URL.createObjectURL(new Blob(chunks, { type: mime }));
      const link = document.createElement("a");
      link.href = url.current;
      link.download = `resource-${identifier(resourceId)}.${extensions[mime]}`;
      document.body.append(link);
      link.click();
      link.remove();
      timer.current = setTimeout(release, 30000);
      setNotice("Download started.");
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e instanceof TypeError
            ? "The download could not be started. Try again."
            : e.message || "The download could not be started.",
        );
    } finally {
      locked.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <div aria-busy={busy}>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button className="btn secondary" disabled={busy} onClick={download}>
        {busy ? "Preparing download…" : "Download authorised file"}
      </button>
    </div>
  );
}
