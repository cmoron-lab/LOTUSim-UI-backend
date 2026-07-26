# LOTUSim UI backend

The bridge between a browser and a running LOTUSim simulation. It exposes a REST API
over the simulation's ROS 2 topics and pushes vessel positions to connected clients
over a websocket.

It is the only piece of the UI that speaks ROS 2. [The
frontend](https://github.com/naval-group/LOTUSim-UI-frontend) talks to this and
nothing else — so this process must be running, with ROS 2 on its environment,
before the UI can show anything at all.

## Installation

ROS 2 and the LOTUSim workspace must be on the environment *before* generating the
message bindings, because the generator reads the message definitions from them:

```shell
source /opt/ros/jazzy/setup.bash          # jazzy on Ubuntu 24.04, humble on 22.04
source "${LOTUSIM_WS}/install/setup.bash"
npm install
npx generate-ros-messages
```

`generate-ros-messages` writes the ROS message bindings under `node_modules`. Skip it
and startup fails on a missing module, with nothing in the error naming ROS.

This half of the pair stays on npm rather than bun: `rclnodejs` is a native addon and
its install drives the message generator, a combination not verified under bun. The
frontend does use bun.

## Running it

From a shell where both `source` lines above have already run:

```shell
npx ts-node src/main.ts
```

It prints `Express & WebSocket server running on http://localhost:5000`. The REST API
and the websocket share that one port.

| variable | default | why you would change it |
| --- | --- | --- |
| `PORT` | 5000 | Something else holds it — on macOS, AirPlay Receiver does. Set the same value in the UI's sidebar. |
| `WS_BROADCAST_MS` | 2000 | 2 s is too coarse to watch a vessel manoeuvre: at 0.35 m/s it moves 70 cm between frames and a tack is over before the next one arrives. Use 200 while watching a run. |

Check it is alive and reaching ROS:

```shell
curl http://localhost:5000/instances
```

An empty list means the backend is healthy but no simulation is running. Start one
with `lotusim run` — see the frontend README for getting `lotusim` onto your PATH.

## API

Every route is mounted at the root. `:instance` is a LOTUSim instance name. Note the
singular/plural split: the collection is `/instances`, everything else is
`/instance/...`.

| method | path | |
| --- | --- | --- |
| GET | `/instances` | list running instances |
| GET | `/instance/:name` | one instance |
| POST | `/instance` | create an instance |
| DELETE | `/instance/:name` | destroy an instance |
| GET | `/instance/:instance/vessels` | every vessel and its position |
| GET | `/instance/:instance/vessel` | one vessel |
| POST | `/instance/:instance/vessel` | one MAS command (spawn, remove) |
| POST | `/instance/:instance/vessels` | a batch of MAS commands |
| DELETE | `/instance/:instance/vessels` | remove every vessel |
| POST | `/instance/:instance/start-scenario` | launch a scenario into the instance |
| POST | `/instance/:instance/stop-scenario` | stop it and clear the scene |
| GET | `/models` | model catalogue |
| GET | `/model/:name` | one model |
| POST | `/model` | create a model |
| DELETE | `/model/:name` | delete a model |
| GET | `/scenarios` | list scenario files |
| GET | `/scenario/:file_name` | read one |
| POST | `/scenario` | create one |
| PUT | `/scenario/:file_name` | overwrite one |
| DELETE | `/scenario/:name` | delete one |
| POST | `/upload` | upload a model archive |
| GET | `/models/*` | static model assets |

`express.static` is mounted on `/models` ahead of the routers, so `GET /models`
answers 301 to `/models/` and the JSON arrives after one redirect. Any client that
follows redirects — axios and curl -L both do — sees it work.

Three routes the current frontend asks for do not exist here, and answer 404:
`POST /instances`, `DELETE /instances/:name` and `DELETE /model` with the name in the
body. Creating and deleting an instance, and deleting a model, are therefore broken
from the UI. Fixing it means agreeing on one spelling; this table is what the server
actually serves today.

The websocket takes one message from each client, `{"instance": "<name>"}`, and from
then on pushes that instance's vessel positions every `WS_BROADCAST_MS`:

```json
[
  {
    "vesselName": "boat1",
    "geoPoint": { "latitude": 1.24, "longitude": 103.72, "altitude": 0 },
    "heading": 90
  }
]
```

Several clients may watch the same instance, and each one receives every frame.

## Tests

```shell
npm test               # jest
npm run test:coverage
```

`src/__tests__/interfaces/websocket.test.ts` runs a real server with real websocket
clients on an ephemeral port. The others mock ROS and drive the routes through
supertest.

One test fails on a clean upstream checkout: `POST /instance/:instance/start-scenario`
answers 400 where the test expects 200. It is inherited rather than caused locally, so
judge a change by whether it moves the failure count, not by whether it is zero.

## Dev notes

Payload shape for `POST /model`:

```json
[
  {
    "model_name": "name",
    "vessel_name": "example_vessel",
    "vessel_position": {
      "position": { "latitude": 10, "longitude": 10, "elevation": 10 }
    },
    "heading": 120,
    "lotusim_params": {
      "sensor": { "publish_ais": false },
      "render_interface": {
        "publish_render": true,
        "renderer_type_name": "frigate"
      },
      "physics_engine_interface": {
        "surface": {
          "ConnectionType": "XDynWebSocket",
          "uri": "ws://127.0.0.1:12345",
          "thrusters": {
            "thrusters1": "PSPropRudd",
            "thrusters2": "SBPropRudd"
          }
        },
        "init_state": "Surface"
      }
    }
  }
]
```

`lotusim_params` is passed through to the vessel's SDF. The `uri` is the xdyn
co-simulation server, which computes the physics — a process separate from both this
backend and the simulator.
