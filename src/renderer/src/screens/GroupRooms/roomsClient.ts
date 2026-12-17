import { DashboardGatewayClient } from "../Chat/dashboardGatewayClient";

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

// @lat: [[sidebar-navigation#Group chats]]
export class RoomsClient {
  private readonly rpc: DashboardGatewayClient;

  constructor(onClose: () => void) {
    this.rpc = new DashboardGatewayClient({ onClose });
  }

  async connect(url: string): Promise<string[] | null> {
    await this.rpc.connect(url);
    const result = await this.rpc.request<{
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
    this.rpc.close();
  }

  async list(): Promise<GroupRoom[]> {
    const rooms = new Map<string, GroupRoom>();
    let offset = 0;
    for (;;) {
      const page = await this.rpc.request<{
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
    const { room } = await this.rpc.request<{ room: GroupRoom }>(
      "groups.create",
      {
        room_id: roomId,
        name,
        members: profiles.map((profile, index) => {
          const handle = `agent-${index + 1}`;
          return { member_id: handle, profile, handle, display_name: profile };
        }),
      },
    );
    return room;
  }

  log(
    roomId: string,
    cursor: number,
  ): Promise<{ events: RoomEvent[]; cursor: number; has_more: boolean }> {
    return this.rpc.request("groups.log", {
      room_id: roomId,
      since_seq: cursor,
      limit: 100,
    });
  }

  async send(roomId: string, eventId: string, text: string): Promise<void> {
    const result = await this.rpc.request<{ accepted: boolean }>(
      "groups.send",
      {
        room_id: roomId,
        event_id: eventId,
        payload: { text, thread_id: eventId },
      },
    );
    if (!result.accepted)
      throw new Error("The gateway did not accept the message.");
  }
}
