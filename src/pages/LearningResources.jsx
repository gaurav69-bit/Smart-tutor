import React, { useState } from "react";
import { useSession } from "../auth/Session.jsx";
import { identifier, useLearning } from "../api/learning.js";
import {
  Command,
  LearningList,
  Pagination,
  idField,
} from "../components/LearningControls.jsx";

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
    [selected, setSelected] = useState(null),
    [download, setDownload] = useState("");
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
                      setDownload("");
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
          <Command
            title="Request protected download"
            path={`/resources/${selected.id}/download`}
            fields={[]}
            submit="Get download"
            validateResult={(r) => {
              if (
                typeof r?.url !== "string" ||
                !r.url.startsWith("/api/resources/") ||
                r.url.startsWith("//")
              )
                throw new Error(
                  "The service returned an unsupported download location.",
                );
            }}
            onSuccess={(r) => setDownload(r.url)}
          />
          {download && (
            <a
              className="btn secondary"
              href={download}
              download
              rel="noreferrer"
            >
              Download authorised file
            </a>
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
                    path={`/resources/${selected.id}/file`}
                    fields={[
                      {
                        name: "file",
                        label: "PDF or still image (up to 3 MB)",
                        type: "file",
                        accept:
                          selected.type === "pdf"
                            ? "application/pdf"
                            : "image/jpeg,image/png,image/webp",
                        required: true,
                      },
                    ]}
                    transform={(d) => {
                      const f = d.get("file");
                      if (!f?.size || f.size > 3 * 1024 * 1024)
                        throw new Error(
                          "Choose a non-empty file up to 3 MB. Large PDF storage awaits backend integration.",
                        );
                      if (
                        !(
                          selected.type === "pdf"
                            ? ["application/pdf"]
                            : ["image/jpeg", "image/png", "image/webp"]
                        ).includes(f.type)
                      )
                        throw new Error(
                          "Choose the declared PDF or a still JPEG, PNG or WebP image.",
                        );
                      d.set("version", String(selected.version));
                      return d;
                    }}
                    onSuccess={reload}
                    submit="Upload file"
                  />
                  <p>
                    Large PDF signed uploads require an accepted
                    storage-provider contract. Videos and external links are not
                    accepted.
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
