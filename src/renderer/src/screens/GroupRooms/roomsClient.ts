export interface RoomMember {
  member_id: string;
  profile: string;
  handle: string;
  display_name?: string | null;
}

export interface GroupRoom {
  room_id: string;
  name: string;
  members: RoomMember[];
}

export interface RoomEvent {
  event_id: string;
  kind: string;
  actor: { display_name?: string | null; profile?: string | null };
  payload: { text?: string; member_id?: string; error?: string };
}

const REQUIRED_METHODS = [
  "groups.list",
  "groups.create",
  "groups.log",
  "groups.send",
];

interface RpcEnvelope<T> {
  result?: T;
  error?: unknown;
}

// @lat: [[sidebar-navigation#Group chats]]
//
// Group RPCs travel over a plain authenticated POST to the dashboard's
// /api/groups/rpc adapter (main-process `groupsRpc` IPC), not a WebSocket: the
// companion loopback shim that fronts remote/SSH connections is REST-only and
// rejects the dashboard WebSocket, so a socket transport leaves remote desktops
// with no group chats at all. The adapter relays each call to /api/ws server
// side, where group dispatch already works end to end.
export class RoomsClient {
  constructor(
    private readonly profile: string | undefined,
    private readonly onClose: () => void,
  ) {}

  private async rpc<T>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> {
    const res = (await window.hermesAPI.groupsRpc(
      this.profile,
      method,
      params,
    )) as RpcEnvelope<T>;
    if (res && typeof res === "object" && "error" in res && res.error) {
      const err = res.error;
      throw new Error(
        typeof err === "object" ? JSON.stringify(err) : String(err),
      );
    }
    return (res as { result: T }).result;
  }

  async connect(): Promise<string[] | null> {
    const result = await this.rpc<{
      driver: boolean;
      methods: string[];
      seatable_profiles: string[];
    }>("groups.capabilities");
    if (
      !result.driver ||
      !REQUIRED_METHODS.every((method) => result.methods.includes(method))
    ) {
      return null;
    }
    return result.seatable_profiles;
  }

  close(): void {
    // REST transport holds no persistent connection; nothing to tear down.
    void this.onClose;
  }

  async list(): Promise<GroupRoom[]> {
    const rooms = new Map<string, GroupRoom>();
    let offset = 0;
    for (;;) {
      const page = await this.rpc<{
        rooms: GroupRoom[];
        next_offset?: number | null;
      }>("groups.list", { offset, limit: 50 });
      for (const room of page.rooms) rooms.set(room.room_id, room);
      if (page.next_offset == null || page.next_offset <= offset)
        return [...rooms.values()];
      offset = page.next_offset;
    }
  }

  async create(
    roomId: string,
    name: string,
    profiles: string[],
  ): Promise<GroupRoom> {
    const { room } = await this.rpc<{ room: GroupRoom }>("groups.create", {
      room_id: roomId,
      name,
      members: profiles.map((profile, index) => {
        const handle = `agent-${index + 1}`;
        return { member_id: handle, profile, handle, display_name: profile };
      }),
    });
    return room;
  }

  log(
    roomId: string,
    cursor: number,
  ): Promise<{ events: RoomEvent[]; cursor: number; has_more: boolean }> {
    return this.rpc("groups.log", {
      room_id: roomId,
      since_seq: cursor,
      limit: 100,
    });
  }

  async send(roomId: string, eventId: string, text: string): Promise<void> {
    const result = await this.rpc<{ accepted: boolean }>("groups.send", {
      room_id: roomId,
      event_id: eventId,
      payload: { text, thread_id: eventId },
    });
    if (!result.accepted)
      throw new Error("The gateway did not accept the message.");
  }
}
