import React from "react";
import { Link } from "react-router-dom";
export const rolePages = {
  student: { title: "Student", heading: "Your learning workspace" },
  tutor: { title: "Tutor", heading: "Your teaching workspace" },
  admin: { title: "Admin", heading: "Your coordination workspace" },
};
export default function RolePage({ role }) {
  const page = rolePages[role];
  return (
    <section className="role-page">
      <p className="eyebrow">{page.title} workspace</p>
      <h1>{page.heading}</h1>
      <p>
        Choose a task. Each page shows the service result, including any
        integration or access failure.
      </p>
      <div className="learning-grid">
        {[
          [
            "profile",
            "Your profile",
            "Edit your details and private profile photo.",
          ],
          [
            "sessions",
            "Sessions",
            "Review session requests, assignments and changes.",
          ],
          [
            "resources",
            "Learning resources",
            "Find published resources or manage your permitted content.",
          ],
          [
            "messages",
            "Messages",
            "Read and send participant-scoped messages.",
          ],
          ["notifications", "Notifications", "Review updates and read status."],
          [
            "announcements",
            "Announcements",
            "Read team and course announcements.",
          ],
          ...(role === "admin"
            ? [
                [
                  "courses",
                  "Courses and enrolments",
                  "Manage course start dates, Tutor allocation and initial enrolments.",
                ],
                [
                  "users",
                  "People and approvals",
                  "Review account status and permitted actions.",
                ],
              ]
            : []),
        ].map(([route, title, body]) => (
          <article className="panel" key={route}>
            <h2>{title}</h2>
            <p>{body}</p>
            <Link className="text-link" to={"/dashboard/" + route}>
              Open {title.toLowerCase()}
            </Link>
          </article>
        ))}
      </div>
      <p className="muted">
        My Units and analytics are scheduled for Week 8; no unit counts or
        statistics are invented.
      </p>
    </section>
  );
}
