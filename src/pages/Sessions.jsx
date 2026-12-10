import React, { useState } from "react";
import { bookingEnd } from "../api/bookings.js";
import { useSession } from "../auth/Session.jsx";
import { useResource } from "../api/services.js";
import { parseSubjects, parseTutors } from "./Tutors.jsx";
import {
  identifier,
  instant,
  localTime,
  deviceTime,
  useLearning,
} from "../api/learning.js";
import {
  Command,
  LearningList,
  idField,
  timeField,
  reasonField,
} from "../components/LearningControls.jsx";

function range(data) {
  const values = Object.fromEntries(data),
    starts_at = instant(values.starts_at),
    ends_at = instant(values.ends_at);
  if (
    Date.parse(starts_at) <= Date.now() ||
    Date.parse(ends_at) <= Date.parse(starts_at)
  )
    throw new Error("Choose a future start and an end after the start.");
  return { ...values, starts_at, ends_at };
}
export default function Sessions({ book = false }) {
  const { account } = useSession(),
    admin = account.role === "admin";
  const [selected, setSelected] = useState(null);
  const requests = useLearning("/booking-requests"),
    sessions = useLearning("/sessions");
  const subjects = useResource("/subjects", parseSubjects),
    tutors = useResource("/tutors", parseTutors);
  const refresh = () => {
    setSelected(null);
    requests.reload();
    sessions.reload();
  };
  return (
    <>
      <p className="eyebrow">YOUR TIME TO LEARN</p>
      <h1>{book ? "Request a session" : "Sessions and requests"}</h1>
      <p>
        Requests await administrator assignment. Changing a session is separate
        from course enrolment. Times below use Australia/Sydney.
      </p>
      {account.role === "student" && (
        <Command
          title="Request a tutoring session"
          path="/booking-requests"
          submit="Send booking request"
          onSuccess={refresh}
          fields={[
            {
              name: "subject_id",
              label: "Subject",
              required: true,
              options: [
                { value: "", label: "Choose a subject" },
                ...(subjects.data || []).map((s) => ({
                  value: s.id,
                  label: s.name,
                })),
              ],
            },
            {
              name: "tutor_id",
              label: "Preferred Tutor",
              required: true,
              options: [
                { value: "", label: "Choose a Tutor" },
                ...(tutors.data || []).map((t) => ({
                  value: t.id,
                  label: t.name,
                })),
              ],
            },
            timeField("starts_at", "Preferred start"),
            timeField("ends_at", "Preferred end"),
            {
              name: "goals",
              label: "Learning goals",
              as: "textarea",
              required: true,
              maxLength: 2000,
            },
          ]}
          transform={(d) => {
            const v = range(d);
            const duration_minutes =
              (Date.parse(v.ends_at) - Date.parse(v.starts_at)) / 60000;
            if (
              !Number.isInteger(duration_minutes) ||
              duration_minutes < 1 ||
              duration_minutes > 1440
            )
              throw new Error(
                "Choose a whole-minute duration from 1 to 1440 minutes.",
              );
            return {
              subject_id: identifier(v.subject_id),
              preferred_tutor_id: identifier(v.tutor_id),
              starts_at: v.starts_at,
              duration_minutes,
              goals: v.goals.trim(),
            };
          }}
        >
          <p>
            Enter dates in your device timezone:{" "}
            {Intl.DateTimeFormat().resolvedOptions().timeZone}. Start and end
            define the duration. Subject and Tutor choices come from the shared
            catalogue.
            {subjects.error && <span role="alert">{subjects.error}</span>}
            {tutors.error && <span role="alert">{tutors.error}</span>}
          </p>
        </Command>
      )}
      <section className="spaced">
        <h2>Booking requests</h2>
        <LearningList resource={requests} empty="No booking requests.">
          {(d) => (
            <div className="learning-grid">
              {d.items.map((r) => (
                <article className="panel" key={r.id}>
                  <h3>Request #{r.id}</h3>
                  <p>{r.goals || "Learning goals not supplied"}</p>
                  <p>
                    {localTime(r.starts_at)} to {localTime(bookingEnd(r))}
                  </p>
                  <p>Status: {r.status}</p>
                  {r.status === "pending" &&
                    account.role === "student" &&
                    String(r.student_id) === String(account.id) && (
                      <Command
                        title={`Withdraw request ${r.id}`}
                        path={`/booking-requests/${r.id}/withdraw`}
                        fields={[]}
                        onSuccess={refresh}
                        confirm
                        submit="Withdraw"
                      />
                    )}
                  {admin && r.status === "pending" && (
                    <Command
                      title={`Assign request ${r.id}`}
                      path="/admin/sessions"
                      fields={[
                        idField("tutor_id", "Approved tutor ID"),
                        {
                          ...timeField("starts_at", "Assigned start"),
                          defaultValue: deviceTime(r.starts_at),
                        },
                        {
                          ...timeField("ends_at", "Assigned end"),
                          defaultValue: deviceTime(bookingEnd(r)),
                        },
                      ]}
                      transform={(d) => {
                        const v = range(d);
                        return {
                          ...v,
                          booking_request_id: r.id,
                          tutor_id: identifier(v.tutor_id),
                        };
                      }}
                      onSuccess={refresh}
                      confirm
                      submit="Assign tutor"
                    />
                  )}
                </article>
              ))}
            </div>
          )}
        </LearningList>
      </section>
      <section className="spaced">
        <h2>Session history and upcoming sessions</h2>
        <LearningList resource={sessions} empty="No sessions are available.">
          {(d) => (
            <div className="learning-grid">
              {d.items.map((s) => (
                <article className="panel" key={s.id}>
                  <h3>Session #{s.id}</h3>
                  <p>
                    {localTime(s.starts_at)} to {localTime(s.ends_at)}
                  </p>
                  <p>
                    {s.status} · Tutor #{s.tutor_id} · Subject #{s.subject_id}
                  </p>
                  <button
                    className="btn secondary"
                    onClick={() => setSelected(s)}
                  >
                    View session {s.id}
                  </button>
                </article>
              ))}
            </div>
          )}
        </LearningList>
      </section>
      {selected && (
        <section className="panel spaced" aria-label="Session details">
          <h2>Session #{selected.id}</h2>
          <p>Status: {selected.status}</p>
          {selected.status === "scheduled" &&
            account.role !== "admin" &&
            Date.parse(selected.starts_at) > Date.now() && (
              <>
                <Command
                  title="Request cancellation"
                  path={`/sessions/${selected.id}/change-requests`}
                  fields={[reasonField]}
                  extra={{ kind: "cancel", version: selected.version }}
                  confirm
                  onSuccess={refresh}
                />
                <Command
                  title="Request rescheduling"
                  path={`/sessions/${selected.id}/change-requests`}
                  fields={[
                    timeField("starts_at", "New start"),
                    timeField("ends_at", "New end"),
                    reasonField,
                  ]}
                  transform={(d) => ({
                    ...range(d),
                    kind: "reschedule",
                    version: selected.version,
                  })}
                  confirm
                  onSuccess={refresh}
                />
              </>
            )}
          {admin &&
            selected.changes
              ?.filter((c) => c.status === "pending")
              .map((c) => (
                <Command
                  key={c.id}
                  title={`Review change ${c.id}`}
                  path={`/admin/sessions/${selected.id}/changes/${c.id}/resolve`}
                  fields={[
                    {
                      name: "decision",
                      label: "Decision",
                      options: ["approve", "reject"],
                    },
                    reasonField,
                  ]}
                  extra={{ version: selected.version }}
                  confirm
                  onSuccess={refresh}
                />
              ))}
          {admin &&
            selected.status === "scheduled" &&
            Date.parse(selected.ends_at) <= Date.now() && (
              <Command
                title="Complete session"
                path={`/admin/sessions/${selected.id}/complete`}
                fields={[
                  {
                    name: "attendance",
                    label: "Attendance",
                    options: [
                      "attended",
                      "student_absent",
                      "tutor_absent",
                      "both_absent",
                    ],
                  },
                  reasonField,
                ]}
                extra={{ version: selected.version }}
                confirm
                onSuccess={refresh}
              />
            )}
        </section>
      )}
    </>
  );
}
