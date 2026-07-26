/*
 * Copyright (c) 2025 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

/**
 * ************************************************************************************
 * *******************************   WEBSOCKET SERVER MODULE   ************************
 * ************************************************************************************
 *
 * Provides a WebSocket server for real-time vessel position updates.
 *
 * Features:
 * - Handles client connections and disconnections.
 * - Identifies clients based on `instance` sent during connection.
 * - Periodically broadcasts vessel position data to each connected client.
 * - Each client receives only the vessels associated with its instance.
 *
 */

import WebSocket from "ws";
import { rosInstances } from "./ros";
import { GeoPoint } from "./geometry";
import http from "http";

/**
 * WebSocketServer class for handling real-time vessel position updates.
 *
 * This server manages WebSocket connections and broadcasts vessel position data
 * to connected clients every 2 seconds.
 */
export class WebSocketServer {
  /**
   * The WebSocket server instance.
   */
  private wss: WebSocket.Server;

  /**
   * Maps each instance name to every WebSocket client watching that instance.
   *
   * A Set, not a single socket: the previous mapping kept one client per instance, so a
   * second viewer of the same simulation completed its handshake, was registered nowhere,
   * and then silently never received a frame.
   */
  private clientNameWsMapping: Map<string, Set<WebSocket>>;
  private wsClientNameMapping: Map<WebSocket, string>;

  /**
   * Handle of the broadcast interval, so that `stop` can clear it.
   */
  private broadcastTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Creates a new WebSocket server.
   */
  constructor(server: http.Server) {
    this.wss = new WebSocket.Server({ server });
    this.clientNameWsMapping = new Map<string, Set<WebSocket>>();
    this.wsClientNameMapping = new Map<WebSocket, string>();
    console.log(`WebSocket server started.`);
  }

  /**
   * Starts the WebSocket server and sets up connection handling.
   *
   * - Listens for new client connections.
   * - Handles incoming messages to identify clients.
   * - Manages client disconnection events.
   * - Broadcasts vessel position data every 2 seconds.
   *
   * @param period: Period between broadcast of vessel position
   */
  public start(period: number): void {
    this.wss.on("connection", (ws: WebSocket) => {
      console.log("A new client connected.");

      ws.on("message", (data: WebSocket.Data) => {
        try {
          const parsed = JSON.parse(data.toString());
          const instanceName = parsed.instance;

          if (typeof parsed.instance !== "string") {
            ws.send('Error: "instance" field must be a string.');
            return;
          } else {
            let clients = this.clientNameWsMapping.get(instanceName);
            if (!clients) {
              clients = new Set<WebSocket>();
              this.clientNameWsMapping.set(instanceName, clients);
            }
            if (!clients.has(ws)) {
              console.log(`Client connected with instance: ${instanceName}`);
              clients.add(ws);
              this.wsClientNameMapping.set(ws, instanceName);
            }
          }
        } catch (error) {
          console.error("Error parsing client message:", error);
          ws.send("Error: Invalid JSON format.");
        }
      });

      // Handle client disconnection
      ws.on("close", () => {
        console.log("A client disconnected.");

        const clientName = this.wsClientNameMapping.get(ws);
        if (clientName) {
          const clients = this.clientNameWsMapping.get(clientName);
          if (clients) {
            clients.delete(ws);
            // Drop the instance entry once its last viewer leaves, so broadcastVesselData
            // stops asking ROS for an instance nobody is watching.
            if (clients.size === 0) {
              this.clientNameWsMapping.delete(clientName);
            }
          }
          console.log("Reason for closure:", `${clientName} has left.`);
        } else {
          console.log("Reason for closure: Unknown client disconnected.");
        }
        this.wsClientNameMapping.delete(ws);
      });

      // Handle connection errors
      ws.on("error", (err: Error) => {
        console.error("Client connection error:", err);
      });
    });

    // Periodically broadcast vessel data to all connected clients
    this.broadcastTimer = setInterval(() => this.broadcastVesselData(), period);
  }

  /**
   * Stops broadcasting and closes the server.
   *
   * The broadcast interval otherwise holds the event loop open for the lifetime of the
   * process, which also leaves no way to shut the server down from a test.
   */
  public stop(): void {
    if (this.broadcastTimer) {
      clearInterval(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    this.wss.close();
  }

  /**
   * Broadcasts vessel position data to all connected clients.
   *
   * Each client receives position data for the vessels in the instance they are associated with.
   */
  private broadcastVesselData(): void {
    this.clientNameWsMapping.forEach((clients, clientName) => {
      const vesselPositionMap = rosInstances.getInstancevesselPositionMap(clientName);

      if (vesselPositionMap) {
        const jsonArray = Array.from(vesselPositionMap.entries()).map(
          ([vesselName, vesselInfo]) => ({
            vesselName: vesselName,
            geoPoint: {
              latitude: vesselInfo.geoPoint?.latitude,
              longitude: vesselInfo.geoPoint?.longitude,
              altitude: vesselInfo.geoPoint?.altitude,
            },
            heading: vesselInfo.heading,
          }),
        );
        // Serialise once, then fan out: every client on this instance gets the same frame.
        const payload = JSON.stringify(jsonArray, null, 2);
        clients.forEach((ws) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(payload);
          } else {
            console.log(`websocket close`);
          }
        });
      } else {
        console.log(`No vessel data found for client: ${clientName}`);
      }
    });
  }
}
