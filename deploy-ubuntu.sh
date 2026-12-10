#!/usr/bin/env bash
set -Eeuo pipefail

# Installs this checkout as a systemd service on an Ubuntu server.
PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="/opt/computer-scientist-or-serial-killer"
SERVICE="computer-scientist-or-serial-killer"
SERVICE_USER="cs-killer"
SERVICE_HOME="/var/lib/cs-killer"
ENV_FILE="/etc/${SERVICE}.env"
PORT="${PORT:-8080}"

run_root() {
  if [[ "${EUID}" -eq 0 ]]; then
    "$@"
  else
    sudo "$@"
  fi
}

if [[ ! -r /etc/os-release ]] || ! . /etc/os-release || [[ "${ID:-}" != "ubuntu" ]]; then
  echo "This deployment script supports Ubuntu only." >&2
  exit 1
fi
if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  echo "PORT must be a number between 1 and 65535." >&2
  exit 1
fi
if [[ "${EUID}" -ne 0 ]] && ! command -v sudo >/dev/null 2>&1; then
  echo "Run as root or install sudo first." >&2
  exit 1
fi

run_root apt-get update
run_root apt-get install -y openjdk-25-jdk-headless maven

if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  run_root useradd --system --home-dir "$SERVICE_HOME" --create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi
run_root install -d -m 0755 "$APP_DIR"
run_root install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$SERVICE_HOME"

# Copy only runtime inputs; Maven will recreate target/ during the build.
for path in src web "Computer Scientists" "Serial Killers" pom.xml README.md; do
  run_root cp -a "$PROJECT_DIR/$path" "$APP_DIR/"
done
run_root chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"

if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -n "${ADMIN_PASSWORD:-}" ]]; then
    password="$ADMIN_PASSWORD"
  else
    read -r -s -p "Choose an admin password: " password
    printf '\n'
  fi
  if [[ -z "$password" ]]; then
    echo "Admin password cannot be empty." >&2
    exit 1
  fi
  escaped_password="${password//\\/\\\\}"
  escaped_password="${escaped_password//\"/\\\"}"
  printf 'ADMIN_PASSWORD="%s"\nPORT="%s"\n' "$escaped_password" "$PORT" | run_root tee "$ENV_FILE" >/dev/null
  run_root chmod 0600 "$ENV_FILE"
  unset password escaped_password
else
  echo "Keeping existing admin settings in $ENV_FILE."
  configured_port="$(sed -n 's/^PORT="\([0-9][0-9]*\)"$/\1/p' "$ENV_FILE" | head -n 1)"
  if [[ -n "$configured_port" ]]; then PORT="$configured_port"; fi
fi

# Build as the service account so Maven dependencies are available when systemd starts it.
cd "$APP_DIR"
run_root runuser -u "$SERVICE_USER" -- env HOME="$SERVICE_HOME" mvn -q clean package

unit_file="/etc/systemd/system/${SERVICE}.service"
run_root tee "$unit_file" >/dev/null <<UNIT
[Unit]
Description=Computer Scientist or Serial Killer game server
After=network.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=/usr/bin/mvn -q exec:java
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${APP_DIR} ${SERVICE_HOME}

[Install]
WantedBy=multi-user.target
UNIT

run_root systemctl daemon-reload
run_root systemctl enable --now "$SERVICE"

echo "Deployment complete. Admin: http://<server-ip>:${PORT}/admin"
echo "Logs: sudo journalctl -u ${SERVICE} -f"
echo "Service: sudo systemctl status ${SERVICE}"
