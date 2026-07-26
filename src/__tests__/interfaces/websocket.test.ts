import http from "http";
import type { AddressInfo } from "net";
import WebSocket from "ws";

const mockGetInstancevesselPositionMap = jest.fn();

jest.mock("../../interfaces/ros", () => ({
  rosInstances: {
    getInstancevesselPositionMap: mockGetInstancevesselPositionMap,
  },
}));

import { WebSocketServer } from "../../interfaces/websocket";

// Short enough that these tests wait milliseconds instead of the 2 s production period.
const BROADCAST_MS = 20;

const vesselMap = (vesselName: string) =>
  new Map([
    [vesselName, { geoPoint: { latitude: 1.2421, longitude: 103.7198, altitude: 0 }, heading: 90 }],
  ]);

describe("WebSocketServer", () => {
  let server: http.Server;
  let wss: WebSocketServer;
  let port: number;
  let clients: WebSocket[];

  beforeEach(async () => {
    clients = [];
    server = http.createServer();
    // Port 0: let the OS pick a free one, so the suite never collides with a running backend.
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
    wss = new WebSocketServer(server);
    wss.start(BROADCAST_MS);
  });

  afterEach(async () => {
    clients.forEach((ws) => ws.close());
    wss.stop();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  /** Connects a client and registers it against `instance`, as the browser client does. */
  const register = async (instance: string): Promise<WebSocket> => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    clients.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ instance }));
    return ws;
  };

  const nextFrame = (ws: WebSocket): Promise<string> =>
    new Promise((resolve) =>
      ws.once("message", (data: WebSocket.Data) => resolve(data.toString())),
    );

  it("serves every client watching the same instance, not just the first", async () => {
    mockGetInstancevesselPositionMap.mockReturnValue(vesselMap("boat1"));

    const first = await register("sim1");
    const second = await register("sim1");
    const frames = await Promise.all([nextFrame(first), nextFrame(second)]);

    // This is the regression: with one socket per instance, `second` was registered
    // nowhere, received nothing, and this await never settled.
    for (const frame of frames) {
      expect(JSON.parse(frame)).toEqual([
        {
          vesselName: "boat1",
          geoPoint: { latitude: 1.2421, longitude: 103.7198, altitude: 0 },
          heading: 90,
        },
      ]);
    }
  });

  it("gives each instance only its own vessels", async () => {
    mockGetInstancevesselPositionMap.mockImplementation((instance: string) =>
      instance === "sim1" ? vesselMap("boat1") : vesselMap("boat2"),
    );

    const onSim1 = await register("sim1");
    const onSim2 = await register("sim2");
    const [frame1, frame2] = await Promise.all([nextFrame(onSim1), nextFrame(onSim2)]);

    expect(JSON.parse(frame1)[0].vesselName).toBe("boat1");
    expect(JSON.parse(frame2)[0].vesselName).toBe("boat2");
  });

  it("stops polling ROS for an instance once its last viewer disconnects", async () => {
    mockGetInstancevesselPositionMap.mockReturnValue(vesselMap("boat1"));

    const only = await register("sim1");
    await nextFrame(only);

    // Clear only after the socket is fully closed: a broadcast firing between the two
    // would count as a call and fail this for the wrong reason.
    await new Promise<void>((resolve) => {
      only.once("close", () => resolve());
      only.close();
    });
    mockGetInstancevesselPositionMap.mockClear();
    await new Promise((resolve) => setTimeout(resolve, BROADCAST_MS * 3));

    expect(mockGetInstancevesselPositionMap).not.toHaveBeenCalled();
  });
});
