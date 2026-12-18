import React, { useEffect, useRef, useState } from "react";
import { Control, IdentityDialog } from "./ServiceForms.jsx";
import {
  mutationConfirmation,
  mutationDigest,
} from "../api/mutationContracts.js";
import { learningRequest } from "../api/learning.js";

export function LearningList({
  resource,
  empty = "No records yet.",
  children,
}) {
  return (
    <section aria-busy={resource.loading}>
      {resource.loading && <p role="status">Loading records…</p>}
      {resource.error && (
        <div className="panel">
          <p role="alert">{resource.error}</p>
          {resource.stale && (
            <p role="status">Showing previously loaded records. Read states and counts may be out of date until the connection recovers.</p>
          )}
          <button className="btn secondary" onClick={resource.reload}>
            Retry list
          </button>
        </div>
      )}
      {!resource.loading &&
        (!resource.error || resource.stale) &&
        (!resource.data?.items.length ? (
          <p>{empty}</p>
        ) : (
          children(resource.data)
        ))}
    </section>
  );
}
export function Command({
  title,
  path,
  method = "POST",
  fields = [],
  extra = {},
  transform,
  onSuccess,
  confirm = false,
  children,
  submit = "Save",
  validateResult,
  perform,
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [success, setSuccess] = useState(""),
    [identity, setIdentity] = useState(false);
  const request = useRef(null),
    lock = useRef(false),
    receipt = useRef(null),
    dialog = useRef(null),
    form = useRef(null),
    draft = useRef(null);
  useEffect(() => () => request.current?.abort(), [path]);
  async function execute() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setSuccess("");
    const controller = new AbortController();
    request.current = controller;
    try {
      const body = transform
        ? await transform(draft.current)
        : { ...Object.fromEntries(draft.current), ...extra };
      const digest = JSON.stringify([path, method, await mutationDigest(body)]);
      if (!receipt.current || receipt.current.digest !== digest)
        receipt.current = { digest, key: crypto.randomUUID() };
      const options = {
        method,
        body,
        signal: controller.signal,
        key: receipt.current.key,
        retry: receipt.current,
      };
      const result = await (perform
        ? perform(body, options)
        : learningRequest(path, options));
      if (controller.signal.aborted) return;
      mutationConfirmation(path, method, body, result);
      if (validateResult) validateResult(result);
      setSuccess("The service confirmed this action.");
      receipt.current = null;
      form.current?.reset();
      onSuccess?.(result);
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(
          e.message || "Unable to reach the service. Your draft has been kept.",
        );
        if (e.status === 428) setIdentity(true);
      }
    } finally {
      lock.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <section className="panel learning-command">
      <h2>{title}</h2>
      {error && <p role="alert">{error}</p>}
      {success && (
        <p role="status" className="success">
          {success}
        </p>
      )}
      <form
        ref={form}
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (lock.current) return;
          draft.current = new FormData(e.currentTarget);
          if (confirm) dialog.current.showModal();
          else execute();
        }}
      >
        <fieldset disabled={busy}>
          {fields.map(({ label, name, options, ...props }) => (
            <Control
              key={name}
              label={label}
              name={name}
              {...props}
              as={options ? "select" : props.as || "input"}
            >
              {options?.map((o) => (
                <option key={o.value ?? o} value={o.value ?? o}>
                  {o.label ?? o}
                </option>
              ))}
            </Control>
          ))}
          {children}
          <button className="btn" type="submit">
            {busy ? "Saving…" : submit}
          </button>
        </fieldset>
      </form>
      {confirm && (
        <dialog
          ref={dialog}
          aria-label={`Confirm ${title}`}
          onClose={() =>
            form.current?.querySelector('button[type="submit"]')?.focus()
          }
        >
          <h2>Confirm {title.toLowerCase()}</h2>
          <p>This changes the selected record. Continue?</p>
          <button
            className="btn secondary"
            onClick={() => dialog.current.close()}
          >
            Keep editing
          </button>{" "}
          <button
            className="btn"
            onClick={() => {
              dialog.current.close();
              execute();
            }}
          >
            Confirm action
          </button>
        </dialog>
      )}
      {identity && <IdentityDialog onClose={() => setIdentity(false)} />}
    </section>
  );
}
export const idField = (name, label) => ({
  name,
  label,
  type: "number",
  min: 1,
  step: 1,
  required: true,
});
export const reasonField = {
  name: "reason",
  label: "Reason",
  as: "textarea",
  required: true,
  maxLength: 1000,
};
export const timeField = (name, label) => ({
  name,
  label,
  type: "datetime-local",
  required: true,
});
export function Pagination({ page, total, limit, onPage }) {
  if (!Number.isFinite(total) || !Number.isSafeInteger(limit) || limit < 1)
    return null;
  return (
    <nav className="learning-actions" aria-label="Pagination">
      <button
        className="btn secondary"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
      >
        Previous
      </button>
      <span>Page {page}</span>
      <button
        className="btn secondary"
        disabled={page * limit >= total}
        onClick={() => onPage(page + 1)}
      >
        Next
      </button>
    </nav>
  );
}
