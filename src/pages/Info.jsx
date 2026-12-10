import { ArrowUpRight } from "lucide-react";
// Public UI adapted from aryalgaurav365-tech/ICT301-project-2-Smart-tutor-
// apps/web/src/main.jsx at 3a9f2bf; original author Gaurav Aryal. ST-23 adapts routing/data only.
import React from "react";
import { Link, useLocation } from "react-router-dom";
export default function Info() {
  const page = useLocation().pathname;
  const data = {
    "/about": [
      "A little guidance. A world of possibility.",
      "SmartTutor is a Group D KOI capstone project connecting students and tutors. The integrated account release supports registration, verification, sign-in, tutor discovery and permitted profile editing. Session, resource, messaging and course interfaces are being connected to the team's services. An interface alone does not confirm a working backend. No tutor accreditation or endorsement is claimed.",
    ],
    "/privacy": [
      "Your learning. Your privacy.",
      "Development notice, pending operator approval: the account service handles names, usernames, email addresses, role-specific profile details and recorded terms consent. Passwords are hashed. Verification, account-email and session records support account access. Student profile photos are private; eligible Tutor photos can appear publicly. New communication and learning services require their own integration review; their storage is not claimed as live here. Use synthetic test details. Retention periods, age/guardian rules, operator contacts and data-request procedures still require approval before public use.",
    ],
    "/terms": [
      "A shared space. A little respect.",
      "Development terms, pending operator approval: keep account credentials private and share only materials you have permission to use. Account activation, course enrolment and tutoring appointments are separate. A session request is not a confirmed booking until the service records administrator assignment. The new session, resource and communication interfaces depend on backend integration and acceptance. No payments are processed. Final service rules and operator contact details must be approved before public use.",
    ],
  }[page];
  return (
    <div className="container page narrow prose">
      <div className="eyebrow">SMARTTUTOR</div>
      <h1>{data?.[0] || "A little off course?"}</h1>
      <p>{data?.[1] || "That page isn’t here. Let’s get you back."}</p>
      <Link className="btn" to="/">
        Back home{" "}
        <ArrowUpRight className="inline-arrow" size={16} aria-hidden="true" />
      </Link>
    </div>
  );
}
