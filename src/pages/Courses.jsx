import React, { useState } from "react";
import {
  useLearning,
  identifier,
  instant,
  localTime,
} from "../api/learning.js";
import { useResource } from "../api/services.js";
import { parseSubjects, parseTutors } from "./Tutors.jsx";
import { ResourceState } from "../components/ServiceForms.jsx";
import {
  Command,
  LearningList,
  idField,
  timeField,
} from "../components/LearningControls.jsx";

export default function Courses() {
  const courses = useLearning("/courses"),
    subjects = useResource("/subjects", parseSubjects),
    tutors = useResource("/tutors", parseTutors);
  const [selected, setSelected] = useState(null),
    [unitCount, setUnitCount] = useState(1);
  const refresh = () => {
    setSelected(null);
    courses.reload();
  };
  return (
    <>
      <p className="eyebrow">COORDINATE LEARNING</p>
      <h1>Courses and enrolments</h1>
      <p>
        Account activation, Tutor approval and course enrolment are separate.
        Only administrators create initial enrolments. Each Student may have at
        most four active units across all courses.
      </p>
      <LearningList
        resource={courses}
        empty="No courses have been supplied by the service."
      >
        {(d) => (
          <div className="learning-grid">
            {d.items.map((c) => (
              <article className="panel" key={c.id}>
                <h2>{c.title}</h2>
                <p>
                  {c.code} · {c.status}
                </p>
                <p>Starts: {localTime(c.starts_at)}</p>
                <button
                  className="btn secondary"
                  onClick={() => setSelected(c)}
                >
                  Manage course {c.id}
                </button>
              </article>
            ))}
          </div>
        )}
      </LearningList>
      <ResourceState resource={subjects}>
        <Command
          title="Create course draft"
          path="/admin/courses"
          fields={[
            {
              name: "code",
              label: "Course code",
              maxLength: 80,
              required: true,
            },
            {
              name: "title",
              label: "Course title",
              maxLength: 200,
              required: true,
            },
          ]}
          transform={(d) => {
            const ids = d.getAll("subject_id").map(identifier);
            if (new Set(ids).size !== ids.length)
              throw new Error("Each subject can appear only once in a course.");
            return {
              code: String(d.get("code")).trim(),
              title: String(d.get("title")).trim(),
              units: ids.map((id, i) => ({
                subject_id: id,
                title: String(d.getAll("unit_title")[i]).trim(),
              })),
            };
          }}
          onSuccess={refresh}
          submit="Create course"
        >
          {Array.from({ length: unitCount }, (_, i) => (
            <div className="learning-grid" key={i}>
              <label>
                Unit {i + 1} subject
                <select name="subject_id" required>
                  <option value="">Choose a subject</option>
                  {subjects.data?.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Unit {i + 1} title
                <input name="unit_title" required maxLength={200} />
              </label>
            </div>
          ))}
          <button
            className="btn secondary"
            type="button"
            onClick={() => setUnitCount((x) => x + 1)}
            disabled={unitCount >= 20}
          >
            Add unit
          </button>
        </Command>
      </ResourceState>
      {selected && (
        <section className="panel spaced" aria-label="Manage course">
          <h2>{selected.title}</h2>
          <p>
            Current version: {selected.version}. Displayed times use
            Australia/Sydney; date entry uses{" "}
            {Intl.DateTimeFormat().resolvedOptions().timeZone}.
          </p>
          <Command
            title="Set course start"
            path={`/admin/courses/${selected.id}/start`}
            method="PATCH"
            fields={[timeField("starts_at", "Course start date and time")]}
            transform={(d) => ({
              starts_at: instant(d.get("starts_at")),
              version: selected.version,
            })}
            confirm
            onSuccess={refresh}
          />
          {selected.status === "draft" && (
            <Command
              title="Launch course"
              path={`/admin/courses/${selected.id}/launch`}
              extra={{ version: selected.version }}
              confirm
              onSuccess={refresh}
              submit="Launch course"
            />
          )}
          {!selected.units?.length && (
            <p>
              No units returned for this course. Refresh after the service
              supplies units.
            </p>
          )}
          {selected.units?.map((u) => (
            <article className="panel spaced" key={u.id}>
              <h3>{u.title}</h3>
              <p>
                Unit #{u.id} · Subject #{u.subject_id}
              </p>
              <p>
                Allocated Tutors:{" "}
                {u.tutors?.map((t) => t.name).join(", ") || "None supplied"}
              </p>
              <ResourceState resource={tutors}>
                <Command
                  title={`Allocate tutor to unit ${u.id}`}
                  path={`/admin/units/${u.id}/tutors`}
                  fields={[
                    {
                      name: "tutor_id",
                      label: "Approved eligible Tutor",
                      required: true,
                      options: [
                        { value: "", label: "Select a Tutor" },
                        ...(tutors.data || [])
                          .filter((t) =>
                            t.subjects.some(
                              (s) => String(s.id) === String(u.subject_id),
                            ),
                          )
                          .map((t) => ({ value: t.id, label: t.name })),
                      ],
                    },
                  ]}
                  transform={(d) => ({
                    tutor_id: identifier(d.get("tutor_id")),
                  })}
                  confirm
                  onSuccess={refresh}
                />
              </ResourceState>
              <h3>Student roster</h3>
              <ul>
                {u.students?.map((s) => (
                  <li key={s.id}>
                    {s.name} — {s.active_count ?? "Count unavailable"} / 4
                    active units
                  </li>
                ))}
              </ul>
              <Command
                title={`Enrol Student in unit ${u.id}`}
                path={`/admin/units/${u.id}/enrolments`}
                fields={[idField("student_id", "Active verified Student ID")]}
                transform={(d) => {
                  const student_id = identifier(d.get("student_id"));
                  if (
                    u.students?.some(
                      (student) => Number(student.id) === student_id,
                    )
                  )
                    throw new Error(
                      "This Student is already enrolled in this unit. Refresh the roster before retrying.",
                    );
                  const known = (courses.data?.items || [])
                    .flatMap((course) => course.units || [])
                    .flatMap((unit) => unit.students || [])
                    .filter((student) => Number(student.id) === student_id);
                  if (
                    known.some(
                      (student) =>
                        Number.isInteger(student.active_count) &&
                        student.active_count >= 4,
                    )
                  )
                    throw new Error(
                      "The latest roster shows four active units for this Student. Refresh the roster before adding another unit.",
                    );
                  return { student_id };
                }}
                confirm
                onSuccess={refresh}
                submit="Enrol Student"
              />
              <p>
                The service must reject duplicate or fifth memberships
                atomically. Counts in this page do not replace server
                enforcement.
              </p>
            </article>
          ))}
        </section>
      )}
    </>
  );
}
