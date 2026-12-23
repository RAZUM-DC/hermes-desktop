// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { RoomsClient } from "../src/renderer/src/screens/GroupRooms/roomsClient";

afterEach(() => vi.unstubAllGlobals());

it("uses the hosted-room contract for a create, send and paginated history round trip over the REST transport", async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const room = { room_id: "room-id", name: "Pilot", members: [] };
  const methods = ["groups.list", "groups.create", "groups.log", "groups.send"];

  // The REST transport sends each group RPC as a plain POST through the
  // main-process `groupsRpc` IPC (which the companion loopback shim forwards);
  // the renderer only sees window.hermesAPI.groupsRpc, so that is what we stub.
  const groupsRpc = vi.fn(
    (
      _profile: string | undefined,
      method: string,
      params?: Record<string, unknown>,
    ) => {
      calls.push({ method, params: params ?? {} });
      const results: Record<string, unknown> = {
        "groups.capabilities": {
          driver: true,
          methods,
          seatable_profiles: ["first", "second"],
        },
        "groups.list":
          (params?.offset ?? 0) === 0
            ? { rooms: [room], next_offset: 50 }
            : { rooms: [{ ...room, room_id: "older" }], next_offset: null },
        "groups.create": { room },
        "groups.send": { accepted: true },
        "groups.log": { events: [], cursor: 9, has_more: false },
      };
      return Promise.resolve({ result: results[method] });
    },
  );
  vi.stubGlobal("window", { hermesAPI: { groupsRpc } });

  const client = new RoomsClient("prof", () => {});
  expect(await client.connect()).toEqual(["first", "second"]);
  expect(await client.list()).toHaveLength(2);
  expect(await client.create("room-id", "Pilot", ["first", "second"])).toEqual(
    room,
  );
  await client.send("room-id", "turn-id", "@agent-2 hello");
  expect((await client.log("room-id", 8)).cursor).toBe(9);
  client.close();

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
});

it("reports the gateway unavailable when the driver is off", async () => {
  const groupsRpc = vi.fn(() =>
    Promise.resolve({
      result: { driver: false, methods: [], seatable_profiles: [] },
    }),
  );
  vi.stubGlobal("window", { hermesAPI: { groupsRpc } });
  const client = new RoomsClient("prof", () => {});
  expect(await client.connect()).toBeNull();
});

it("surfaces an adapter error as a thrown error", async () => {
  const groupsRpc = vi.fn(() =>
    Promise.resolve({ error: { code: 503, message: "dashboard_unavailable" } }),
  );
  vi.stubGlobal("window", { hermesAPI: { groupsRpc } });
  const client = new RoomsClient("prof", () => {});
  await expect(client.connect()).rejects.toThrow();
});
