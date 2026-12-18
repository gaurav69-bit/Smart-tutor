import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useSession } from "../auth/Session.jsx";
import { localTime, useLearning } from "../api/learning.js";
import { Command, LearningList } from "../components/LearningControls.jsx";

export default function Communication({ mode = "messages" }) {
  const { account } = useSession();
  const [conversation, setConversation] = useState(null);
  const list = useLearning(
    mode === "messages" ? "/conversations" : `/${mode}`,
    { poll: true },
  );
  return (
    <>
      <p className="eyebrow">STAY CONNECTED</p>
      <h1>
        {mode === "messages"
          ? "Messages"
          : mode === "notifications"
            ? "Notifications"
            : "Announcements"}
      </h1>
      <p>
        Updates refresh every five seconds while this page is open. Access is
        checked by the service.
      </p>
      <LearningList resource={list} empty={`No ${mode} yet.`}>
        {(d) => (
          <div className="learning-grid">
            {d.items.map((item) => (
              <article className="panel" key={item.id}>
                <h2>{item.title || `Conversation #${item.id}`}</h2>
                <p>{item.body}</p>
                <p>{localTime(item.created_at)}</p>
                {Number.isSafeInteger(item.unread_count) && (
                  <p aria-label="Unread count">{item.unread_count} unread</p>
                )}
                {mode === "messages" && (
                  <button
                    className="btn secondary"
                    onClick={() => setConversation(item)}
                  >
                    Read conversation {item.id}
                  </button>
                )}
                {mode === "notifications" && (
                  <>
                    {!item.read_at && (
                      <Command
                        title={`Mark notification ${item.id} read`}
                        path={`/notifications/${item.id}/read`}
                        onSuccess={list.reload}
                        submit="Mark read"
                      />
                    )}
                    {typeof item.path === "string" &&
                      /^\/dashboard\/(sessions|resources)(\/\d+)?$/.test(
                        item.path,
                      ) && <Link to={item.path}>View related item</Link>}
                  </>
                )}
              </article>
            ))}
          </div>
        )}
      </LearningList>
      {mode === "messages" && conversation && ![401, 403, 404].includes(list.errorStatus) && (
        <MessageThread
          key={conversation.id}
          conversation={conversation}
          onRead={list.reload}
        />
      )}
      {mode === "announcements" && account.role === "admin" && (
        <Command
          title="Create announcement"
          path="/admin/announcements"
          fields={[
            { name: "title", label: "Title", required: true, maxLength: 200 },
            {
              name: "body",
              label: "Announcement",
              as: "textarea",
              required: true,
              maxLength: 5000,
            },
            {
              name: "audience",
              label: "Audience",
              options: ["all", "student", "tutor"],
            },
          ]}
          confirm
          onSuccess={list.reload}
          submit="Publish announcement"
        />
      )}
    </>
  );
}
function MessageThread({ conversation, onRead }) {
  const thread = useLearning(`/conversations/${conversation.id}/messages`, {
    poll: true,
  });
  // Duplicate API records are rendered once in stable ID order; text stays escaped by React.
  return (
    <section className="panel spaced" aria-label="Conversation">
      <h2>{conversation.title || `Conversation #${conversation.id}`}</h2>
      <LearningList resource={thread} empty="No messages in this conversation.">
        {(d) => (
          <ol className="message-history">
            {[...new Map(d.items.map((x) => [Number(x.id), x])).values()]
              .sort((a, b) => Number(a.id) - Number(b.id))
              .map((m) => (
                <li key={m.id}>
                  <b>{m.sender_name || `Participant #${m.sender_id}`}</b>
                  <p className="message-text">{m.body}</p>
                  <small>
                    {localTime(m.created_at)} ·{" "}
                    {m.read_at ? "Read" : "Read receipt not supplied"}
                  </small>
                </li>
              ))}
          </ol>
        )}
      </LearningList>
      {![401, 403, 404].includes(thread.errorStatus) && <>
      <Command
        title="Mark conversation read"
        path={`/conversations/${conversation.id}/read`}
        onSuccess={() => {
          thread.reload();
          onRead();
        }}
        submit="Mark messages read"
      />
      <Command
        title="Send a message"
        path={`/conversations/${conversation.id}/messages`}
        fields={[
          {
            name: "body",
            label: "Message",
            as: "textarea",
            required: true,
            maxLength: 5000,
          },
        ]}
        transform={(d) => {
          const body = String(d.get("body")).trim();
          if (!body) throw new Error("Write a message before sending.");
          return { body };
        }}
        onSuccess={() => {
          thread.reload();
          onRead();
        }}
        submit="Send message"
      />
      </>}
    </section>
  );
}
