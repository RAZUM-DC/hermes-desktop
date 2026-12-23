import { useEffect, useRef, useState, type FormEvent, type JSX } from "react";
import { useI18n } from "../../components/useI18n";
import { RoomsClient, type GroupRoom, type RoomEvent } from "./roomsClient";
import "./groupRooms.css";

type Connection =
  | { state: "connecting" | "unavailable" | "disconnected" }
  | { state: "ready"; client: RoomsClient; profiles: string[] };

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function GroupRooms({
  profile,
}: {
  profile: string;
}): JSX.Element {
  const { t } = useI18n();
  const [connection, setConnection] = useState<Connection>({
    state: "connecting",
  });
  const [attempt, setAttempt] = useState(0);
  const [roomId, setRoomId] = useState("");

  useEffect(() => {
    let active = true;
    const client = new RoomsClient(() => {
      if (active) setConnection({ state: "disconnected" });
    });

    void (async () => {
      try {
        const status = await window.hermesAPI.startDashboard(profile);
        if (!active) return;
        const profiles =
          status.running && status.connection?.wsUrl
            ? await client.connect(status.connection.wsUrl)
            : null;
        if (active)
          setConnection(
            profiles
              ? { state: "ready", client, profiles }
              : { state: "unavailable" },
          );
      } catch {
        if (active) setConnection({ state: "unavailable" });
      }
    })();

    return () => {
      active = false;
      client.close();
    };
  }, [attempt, profile]);

  return (
    <section className="group-rooms">
      <header>
        <h1>{t("navigation.groupRooms")}</h1>
      </header>
      {connection.state === "ready" ? (
        <RoomWorkspace
          client={connection.client}
          profiles={connection.profiles}
          roomId={roomId}
          selectRoom={setRoomId}
        />
      ) : (
        <div className="group-rooms-status">
          <p role="status">
            {t(
              `navigation.rooms.${connection.state === "connecting" ? "loading" : connection.state}`,
            )}
          </p>
          {connection.state !== "connecting" && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setConnection({ state: "connecting" });
                setAttempt((value) => value + 1);
              }}
            >
              {t("navigation.rooms.retry")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function RoomWorkspace({
  client,
  profiles,
  roomId,
  selectRoom,
}: {
  client: RoomsClient;
  profiles: string[];
  roomId: string;
  selectRoom: (id: string) => void;
}): JSX.Element {
  const { t } = useI18n();
  const [rooms, setRooms] = useState<GroupRoom[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [members, setMembers] = useState<string[]>(profiles.slice(0, 2));
  const room = rooms.find((item) => item.room_id === roomId);
  const creation = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => {
    let active = true;
    void client
      .list()
      .then((items) => {
        if (active) setRooms(items);
      })
      .catch((failure) => {
        if (active) setError(failureMessage(failure));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client]);

  async function refresh(): Promise<void> {
    setLoading(true);
    setError("");
    try {
      setRooms(await client.list());
    } catch (failure) {
      setError(failureMessage(failure));
    } finally {
      setLoading(false);
    }
  }

  async function create(event: FormEvent): Promise<void> {
    event.preventDefault();
    const title = name.trim();
    if (
      !title ||
      members.length < 2 ||
      members.length > 6 ||
      creating ||
      loading
    )
      return;
    setCreating(true);
    setError("");
    const key = JSON.stringify([title, members]);
    if (creation.current?.key !== key)
      creation.current = { key, id: crypto.randomUUID() };
    try {
      const created = await client.create(creation.current.id, title, members);
      setRooms((items) => [
        created,
        ...items.filter((item) => item.room_id !== created.room_id),
      ]);
      selectRoom(created.room_id);
      creation.current = null;
      setName("");
    } catch (failure) {
      setError(failureMessage(failure));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="group-rooms-workspace">
      <aside className="group-rooms-list">
        <form
          className="group-rooms-create"
          onSubmit={(event) => void create(event)}
        >
          <label>
            {t("navigation.rooms.name")}
            <input
              maxLength={200}
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {profiles.length < 2 ? (
            <p>{t("navigation.rooms.noAgents")}</p>
          ) : (
            <fieldset>
              <legend>{t("navigation.rooms.members")}</legend>
              {profiles.map((candidate) => (
                <label key={candidate} className="group-rooms-checkbox">
                  <input
                    type="checkbox"
                    checked={members.includes(candidate)}
                    disabled={
                      creating ||
                      (!members.includes(candidate) && members.length >= 6)
                    }
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setMembers((items) =>
                        checked
                          ? [...items, candidate]
                          : items.filter((item) => item !== candidate),
                      );
                    }}
                  />
                  {candidate}
                </label>
              ))}
            </fieldset>
          )}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading || creating || !name.trim() || members.length < 2}
          >
            {t("navigation.rooms.create")}
          </button>
        </form>
        {error && (
          <p role="alert" className="group-rooms-error">
            {error}
          </p>
        )}
        <button
          type="button"
          className="btn btn-secondary"
          disabled={loading || creating}
          onClick={() => void refresh()}
        >
          {t("navigation.rooms.refresh")}
        </button>
        {!loading && !error && rooms.length === 0 && (
          <p>{t("navigation.rooms.noRooms")}</p>
        )}
        {rooms.map((item) => (
          <button
            className="group-rooms-item"
            type="button"
            key={item.room_id}
            aria-current={item.room_id === roomId}
            onClick={() => selectRoom(item.room_id)}
          >
            {item.name}
          </button>
        ))}
      </aside>
      {room ? (
        <RoomConversation key={room.room_id} client={client} room={room} />
      ) : (
        <p className="group-rooms-status">{t("navigation.rooms.selectRoom")}</p>
      )}
    </div>
  );
}

function RoomConversation({
  client,
  room,
}: {
  client: RoomsClient;
  room: GroupRoom;
}): JSX.Element {
  const { t } = useI18n();
  const [entries, setEntries] = useState<RoomEvent[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [sendError, setSendError] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const pending = useRef<{ id: string; text: string } | null>(null);
  const history = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let cursor = 0;
    async function read(): Promise<void> {
      try {
        let more = true;
        while (active && more) {
          const page = await client.log(room.room_id, cursor);
          if (!active) return;
          if (page.events.length) {
            const visible = page.events.filter((entry) =>
              ["message.user", "message.member", "turn.failed"].includes(
                entry.kind,
              ),
            );
            if (visible.length) setEntries((items) => [...items, ...visible]);
          }
          more = page.has_more && page.cursor > cursor;
          cursor = page.cursor;
        }
        if (active) setHistoryError("");
      } catch (failure) {
        if (active) setHistoryError(failureMessage(failure));
      } finally {
        if (active) {
          setHistoryLoaded(true);
          timer = window.setTimeout(() => void read(), 2000);
        }
      }
    }
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [client, room.room_id]);

  useEffect(() => {
    const log = history.current;
    if (log && stickToBottom.current) log.scrollTop = log.scrollHeight;
  }, [entries]);

  async function send(event: FormEvent): Promise<void> {
    event.preventDefault();
    const message = text.trim();
    if (!message || sending) return;
    if (pending.current?.text !== message)
      pending.current = { id: crypto.randomUUID(), text: message };
    setSending(true);
    setSendError("");
    try {
      await client.send(room.room_id, pending.current.id, message);
      pending.current = null;
      setText("");
    } catch (failure) {
      setSendError(failureMessage(failure));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="group-rooms-conversation">
      <h2>{room.name}</h2>
      <ul
        className="group-rooms-roster"
        aria-label={t("navigation.rooms.members")}
      >
        {room.members.map((member) => (
          <li key={member.member_id}>
            {member.display_name || member.profile} @{member.handle}
          </li>
        ))}
      </ul>
      <div
        className="group-rooms-history"
        role="log"
        ref={history}
        onScroll={(event) => {
          const log = event.currentTarget;
          stickToBottom.current =
            log.scrollHeight - log.clientHeight - log.scrollTop < 50;
        }}
      >
        {historyError && (
          <p role="alert" className="group-rooms-error">
            {historyError}
          </p>
        )}
        {!historyError && entries.length === 0 && (
          <p>
            {t(
              historyLoaded
                ? "navigation.rooms.noMessages"
                : "navigation.rooms.loadingHistory",
            )}
          </p>
        )}
        {entries.map((entry) => {
          if (entry.kind === "turn.failed") {
            return (
              <p className="group-rooms-error" key={entry.event_id}>
                {t("navigation.rooms.turnFailed")} {entry.payload.error}
              </p>
            );
          }
          const author =
            entry.kind === "message.user"
              ? entry.actor.display_name || t("navigation.rooms.you")
              : entry.actor.display_name ||
                entry.actor.profile ||
                t("navigation.rooms.agent");
          return (
            <article
              key={entry.event_id}
              className="group-rooms-message"
              data-author={entry.kind}
            >
              <strong>{author}</strong>
              <p>{entry.payload.text}</p>
            </article>
          );
        })}
      </div>
      <form
        className="group-rooms-composer"
        onSubmit={(event) => void send(event)}
      >
        {sendError && (
          <p role="alert" className="group-rooms-error">
            {sendError}
          </p>
        )}
        <label>
          {t("navigation.rooms.message")}
          <textarea
            maxLength={16384}
            rows={2}
            value={text}
            readOnly={sending}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={!text.trim() || sending}
        >
          {t("navigation.rooms.send")}
        </button>
      </form>
    </div>
  );
}
