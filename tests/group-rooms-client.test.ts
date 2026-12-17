// @vitest-environment node
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { afterEach, expect, it, vi } from "vitest";
import { RoomsClient } from "../src/renderer/src/screens/GroupRooms/roomsClient";

afterEach(() => vi.unstubAllGlobals());

it("uses the hosted-room contract for a create, send and paginated history round trip", async () => {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("WebSocket", WebSocket);
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const client = new RoomsClient(() => {});
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const room = { room_id: "room-id", name: "Pilot", members: [] };
  const methods = ["groups.list", "groups.create", "groups.log", "groups.send"];
  server.on("connection", (socket) => {
    socket.on("message", (frame) => {
      const { id, method, params } = JSON.parse(String(frame));
      calls.push({ method, params });
      const results = {
        "groups.capabilities": {
          driver: true,
          methods,
          seatable_profiles: ["first", "second"],
        },
        "groups.list":
          params.offset === 0
            ? { rooms: [room], next_offset: 50 }
            : { rooms: [{ ...room, room_id: "older" }], next_offset: null },
        "groups.create": { room },
        "groups.send": { accepted: true },
        "groups.log": { events: [], cursor: 9, has_more: false },
      };
      socket.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: results[method as keyof typeof results],
        }),
      );
    });
  });

  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test port");
    expect(
      await client.connect(`ws://127.0.0.1:${address.port}/agent/api/ws`),
    ).toEqual(["first", "second"]);
    expect(await client.list()).toHaveLength(2);
    expect(
      await client.create("room-id", "Pilot", ["first", "second"]),
    ).toEqual(room);
    await client.send("room-id", "turn-id", "@agent-2 hello");
    expect((await client.log("room-id", 8)).cursor).toBe(9);
    expect(calls.slice(-3)).toEqual([
      {
        method: "groups.create",
        params: {
          room_id: "room-id",
          name: "Pilot",
          members: [
            {
              member_id: "agent-1",
              profile: "first",
              handle: "agent-1",
              display_name: "first",
            },
            {
              member_id: "agent-2",
              profile: "second",
              handle: "agent-2",
              display_name: "second",
            },
          ],
        },
      },
      {
        method: "groups.send",
        params: {
          room_id: "room-id",
          event_id: "turn-id",
          payload: { thread_id: "turn-id", text: "@agent-2 hello" },
        },
      },
      {
        method: "groups.log",
        params: { room_id: "room-id", since_seq: 8, limit: 100 },
      },
    ]);
  } finally {
    client.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
