import React, { useState } from "react";
import { useSession } from "../auth/Session.jsx";
import { uploadResourceFile } from "../api/resourceFiles.js";
import { apiBase } from "../api/services.js";
import { identifier, useLearning } from "../api/learning.js";
import {
  Command,
  LearningList,
  Pagination,
  idField,
} from "../components/LearningControls.jsx";

const largeUploadsConfigured = Boolean(
  import.meta.env.VITE_RESOURCE_STORAGE_ORIGIN,
);

function fields(r = {}) {
  return [
    {
      name: "title",
      label: "Title",
      required: true,
      maxLength: 200,
      defaultValue: r.title,
    },
    {
      name: "description",
      label: "Description",
      as: "textarea",
      required: true,
      maxLength: 5000,
      defaultValue: r.description,
    },
    { ...idField("subject_id", "Subject ID"), defaultValue: r.subject_id },
    {
      name: "difficulty",
      label: "Difficulty",
      options: ["beginner", "intermediate", "advanced"],
      defaultValue: r.difficulty,
    },
    {
      name: "type",
      label: "File type",
      options: ["pdf", "image"],
      defaultValue: r.type,
      disabled: !!r.id,
    },
  ];
}
export default function LearningResources() {
  const { account } = useSession(),
    [filters, setFilters] = useState({}),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(null);
  const params = new URLSearchParams({
      ...filters,
      page: String(page),
      limit: "12",
    }),
    data = useLearning(`/resources?${params}`);
  const reload = () => {
    setSelected(null);
    data.reload();
  };
  return (
    <>
      <p className="eyebrow">KEEP EXPLORING</p>
      <h1>Learning resources</h1>
      <p>
        Explore published teaching materials. Files remain protected by your
        account and course permissions.
      </p>
      <form
        className="panel learning-filters"
        aria-label="Filter resources"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setFilters(
            Object.fromEntries(
              [...new FormData(e.currentTarget)].filter(([, v]) => v),
            ),
          );
        }}
      >
        <label>
          Keyword
          <input name="keyword" maxLength={100} />
        </label>
        <label>
          Subject ID
          <input name="subject_id" type="number" min={1} />
        </label>
        <label>
          Tutor ID
          <input name="tutor_id" type="number" min={1} />
        </label>
        <label>
          Difficulty
          <select name="difficulty">
            <option value="">All levels</option>
            {["beginner", "intermediate", "advanced"].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <label>
          Type
          <select name="type">
            <option value="">PDFs and images</option>
            <option value="pdf">PDF</option>
            <option value="image">Image</option>
          </select>
        </label>
        <label>
          Collection
          <select name="scope">
            <option value="published">Published</option>
            {account.role === "tutor" && (
              <option value="own">My drafts and publications</option>
            )}
            {account.role === "admin" && (
              <option value="admin">Content administration</option>
            )}
          </select>
        </label>
        <button className="btn">Apply filters</button>
      </form>
      <LearningList resource={data} empty="No resources match these filters.">
        {(d) => (
          <>
            <div className="learning-grid">
              {d.items.map((r) => (
                <article className="panel" key={r.id}>
                  <h2>{r.title}</h2>
                  <p>{r.description}</p>
                  <p>
                    {r.difficulty} · {r.type} · {r.status}
                  </p>
                  <p>
                    Tutor ratings are available on the Tutor profile when
                    supplied; no resource rating is inferred.
                  </p>
                  <button
                    className="btn secondary"
                    onClick={() => {
                      setSelected(r);
                    }}
                  >
                    Open resource {r.id}
                  </button>
                </article>
              ))}
            </div>
            <Pagination
              page={page}
              total={d.total}
              limit={d.limit}
              onPage={setPage}
            />
          </>
        )}
      </LearningList>
      {account.role === "tutor" && (
        <Command
          title="Create resource draft"
          path="/resources"
          fields={fields()}
          transform={(d) => ({
            ...Object.fromEntries(d),
            subject_id: identifier(d.get("subject_id")),
          })}
          onSuccess={reload}
          submit="Create draft"
        />
      )}
      {selected && (
        <section className="panel spaced" aria-label="Resource details">
          <h2>{selected.title}</h2>
          <p>{selected.description}</p>
          {Number.isSafeInteger(Number(selected.file_id)) &&
          Number(selected.file_id) > 0 ? (
            <a
              className="btn secondary"
              href={`${apiBase}/resources/${identifier(selected.id)}/files/${identifier(selected.file_id)}`}
              download
              rel="noreferrer"
            >
              Download authorised file
            </a>
          ) : (
            <p>No downloadable file is currently supplied by the service.</p>
          )}
          {(account.role === "admin" ||
            (account.role === "tutor" &&
              String(account.id) === String(selected.tutor_id))) && (
            <>
              {(selected.status === "draft" || account.role === "admin") && (
                <Command
                  title="Edit resource"
                  path={`/resources/${selected.id}`}
                  method="PATCH"
                  fields={fields(selected)}
                  transform={(d) => ({
                    ...Object.fromEntries(d),
                    type: selected.type,
                    subject_id: identifier(d.get("subject_id")),
                    version: selected.version,
                  })}
                  onSuccess={reload}
                />
              )}
              {selected.status === "draft" && account.role === "tutor" && (
                <>
                  <Command
                    title="Upload draft file"
                    path={`/resources/${selected.id}/files`}
                    fields={[
                      {
                        name: "file",
                        label:
                          selected.type === "pdf"
                            ? largeUploadsConfigured
                              ? "PDF (up to 20 MiB)"
                              : "PDF (up to 3 MiB)"
                            : "Still image (up to 3 MiB)",
                        type: "file",
                        accept:
                          selected.type === "pdf"
                            ? "application/pdf"
                            : "image/jpeg,image/png,image/webp",
                        required: true,
                      },
                    ]}
                    transform={(d) => {
                      if (
                        !largeUploadsConfigured &&
                        d.get("file")?.size > 3 * 1024 * 1024
                      )
                        throw new Error(
                          "Choose a file up to 3 MiB. Larger PDF uploads are not enabled.",
                        );
                      d.set("version", String(selected.version));
                      return d;
                    }}
                    perform={(form, options) =>
                      uploadResourceFile(selected, form, options)
                    }
                    onSuccess={reload}
                    submit="Upload file"
                  />
                  <p>
                    {largeUploadsConfigured
                      ? "Large PDFs use a private upload permission followed by server validation."
                      : "PDFs and still images up to 3 MiB are supported. Larger PDF uploads are not enabled."}{" "}
                    Videos and external links are not accepted.
                  </p>
                  <Command
                    title="Publish draft"
                    path={`/resources/${selected.id}/publish`}
                    extra={{ version: selected.version }}
                    confirm
                    onSuccess={reload}
                    submit="Publish validated file"
                  />
                </>
              )}
              {(selected.status === "draft" || account.role === "admin") && (
                <Command
                  title="Delete resource"
                  path={`/resources/${selected.id}`}
                  method="DELETE"
                  extra={{ version: selected.version }}
                  confirm
                  onSuccess={reload}
                  submit="Delete resource"
                />
              )}
            </>
          )}
        </section>
      )}
    </>
  );
}
