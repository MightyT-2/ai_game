# Computer Scientist or Serial Killer?

A Java 17 web game for the IEEE Computer Science Club. The host creates a room at `/admin`; players join at `/` using the room code or QR code.

## Run locally

From the project root, set an admin password and start the server:

```sh
ADMIN_PASSWORD='choose-a-password' mvn compile exec:java
```

Open [http://localhost:8080/admin](http://localhost:8080/admin). Set `PORT` to change the listening port. Admin sessions expire after 12 hours. Java 17 and Maven are required.

Game rooms and scores are kept in memory, so they reset when the server stops. The admin lobby's **QR join address** controls the address encoded in the locally generated QR code. Players' devices must be able to reach that address.

## Deploy on Ubuntu

From a checkout of the project on an Ubuntu server, run:

```sh
sudo ./deploy-ubuntu.sh
```

The script installs OpenJDK 17 and Maven, builds the app, creates a restricted `cs-killer` service account, saves the admin password in `/etc/computer-scientist-or-serial-killer.env`, and installs/enables a systemd service. It prompts for the admin password if `ADMIN_PASSWORD` is not already set. To choose a port, set `PORT` before running the script:

```sh
sudo env PORT=8080 ./deploy-ubuntu.sh
```

Use `sudo systemctl status computer-scientist-or-serial-killer` to inspect the service and `sudo journalctl -u computer-scientist-or-serial-killer -f` to follow its logs. Edit the environment file and restart the service to change its password or port:

```sh
sudoedit /etc/computer-scientist-or-serial-killer.env
sudo systemctl restart computer-scientist-or-serial-killer
```

The script does not change the server firewall. If UFW is enabled, allow the selected port (for example, `sudo ufw allow 8080/tcp`). Set the admin lobby's QR join address to the server's reachable IP and port. For a public deployment, put the app behind HTTPS so the admin password and player traffic are encrypted.

## How the source is organized

- `src/main/java/club/ieee/GameServer.java` starts the HTTP server, loads questions, implements the JSON API, enforces admin sessions, and generates QR PNGs.
- `web/index.html` is the shared page shell. It loads the styles and browser code.
- `web/app.js` renders the join, admin, and player screens and polls the API for game state.
- `web/style.css` contains the responsive dark theme and screen/component styles.
- `Computer Scientists/` and `Serial Killers/` contain the image-backed question bank. Each supported image file becomes a question; its filename without the extension is the displayed name.
- `deploy-ubuntu.sh` installs and starts the app as a systemd service.

### Game flow and API

The server holds one in-memory `Room` at a time. Its phases are `lobby`, `question`, `answer`, and `ended`. Starting a game shuffles the loaded people into a deck. Questions last 20 seconds or end when all players answer. The answer phase lasts seven seconds only when the host enables **Timed answer screens**; otherwise the host advances it manually.

The main API routes are:

| Route | Purpose |
| --- | --- |
| `POST /api/admin-login` | Check `ADMIN_PASSWORD` and return a 12-hour admin token. |
| `POST /api/room` | Create a room; requires the admin token. |
| `POST /api/join` | Add a player using a room code and unique name. |
| `POST /api/state` | Return a player or admin snapshot. Admin snapshots include the answer chart counts. |
| `POST /api/start`, `/api/next`, `/api/end`, `/api/settings` | Host controls; require the admin token. |
| `POST /api/answer` | Submit a player's answer for the current question. |
| `GET /api/qr?text=...` | Generate a QR PNG locally for the supplied URL. |

The Java API synchronizes room mutations so concurrent player requests and host actions update shared state consistently. During a player's question, the person’s name and category are hidden in the state response; those details appear during the answer reveal.

### Editing questions and facts

Add or replace image files in either category folder. Use a clear filename such as `Ada Lovelace.jpg`; that becomes the name shown in the reveal. `GameServer.fact()` contains the short facts shown after each answer. Add an entry there to provide a specific fact; otherwise the app uses a category-level fallback sentence.

### Editing the browser UI

`web/app.js` contains the screen renderers and UI event handlers. The bottom of the file selects the screen based on the URL path (`/admin`, `/play`, or the join page). `web/style.css` holds the design tokens near the top and component rules below. The `GameServer` class has comments around the API, room transitions, and state serialization to explain the server-side game flow.
