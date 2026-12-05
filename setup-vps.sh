#!/usr/bin/env bash
set -euo pipefail

app=/opt/business-ledger
config_dir=/etc/business-ledger
env_file=$config_dir/ledger.env
home_dir=$(getent passwd hermes | cut -d: -f6)
if [[ $EUID != 0 || ! -d $home_dir/.hermes || ! -f $app/server.mjs ]]; then
  echo 'Запустите от root на VPS, где Hermes установлен под пользователем hermes.' >&2
  exit 1
fi

if [[ ! -x $app/node ]]; then
  node_bin=$(command -v node || true)
  if [[ -z $node_bin ]]; then
    node_bin=$(find "$home_dir/.hermes/tools" -path '*/bin/node' -type f | sort -V | tail -n 1)
  fi
  if [[ -z $node_bin ]]; then
    echo 'Node.js с поддержкой SQLite не найден.' >&2
    exit 1
  fi
  "$node_bin" -e 'require("node:sqlite")'
  install -m 755 "$node_bin" "$app/node"
fi
"$app/node" -e 'require("node:sqlite")'
install -d -m 700 "$config_dir"

if [[ ! -f $env_file ]]; then
  read -rsp 'Новый пароль панели (16+ букв, цифр или знаков . _ ~ -): ' password
  printf '\n'
  if [[ ! $password =~ ^[a-zA-Z0-9._~-]{16,}$ ]]; then
    echo 'Используйте 16 или больше символов из указанного набора.' >&2
    exit 1
  fi
  token=$(openssl rand -hex 32)
  (umask 077; printf 'LEDGER_USER=owner\nLEDGER_PASSWORD=%s\nLEDGER_INGEST_TOKEN=%s\n' "$password" "$token" > "$env_file")
  unset password
else
  token=$(sed -n 's/^LEDGER_INGEST_TOKEN=//p' "$env_file")
  if [[ ! $token =~ ^[a-fA-F0-9]{64}$ ]]; then
    echo 'Существующий файл службы должен содержать токен интеграции.' >&2
    exit 1
  fi
fi
install -d -o hermes -g hermes -m 700 "$home_dir/.config/business-ledger"
token_file=$(mktemp "$config_dir/ingest.XXXXXXXX")
trap 'rm -f -- "$token_file"' EXIT
printf '%s\n' "$token" > "$token_file"
install -o hermes -g hermes -m 600 "$token_file" "$home_dir/.config/business-ledger/token"
unset token

skill_dir=$home_dir/.hermes/skills/business-ledger
install -d -o hermes -g hermes -m 755 "$skill_dir"
if [[ ! -e $skill_dir/SKILL.md ]] || cmp -s "$app/hermes-SKILL.md" "$skill_dir/SKILL.md"; then
  install -o hermes -g hermes -m 644 "$app/hermes-SKILL.md" "$skill_dir/SKILL.md"
else
  echo 'Найден изменённый навык business-ledger. Запись поверх него отменена.' >&2
  exit 1
fi

cat > /etc/systemd/system/business-ledger.service <<'UNIT'
[Unit]
Description=Business Ledger
After=network.target

[Service]
DynamicUser=yes
StateDirectory=business-ledger
StateDirectoryMode=0700
EnvironmentFile=/etc/business-ledger/ledger.env
Environment=LEDGER_DB=/var/lib/business-ledger/ledger.sqlite
Environment=LEDGER_ORIGIN=http://127.0.0.1:8787
WorkingDirectory=/opt/business-ledger
ExecStart=/opt/business-ledger/node /opt/business-ledger/server.mjs
Restart=on-failure
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes

[Install]
WantedBy=multi-user.target
UNIT
systemd-analyze verify /etc/systemd/system/business-ledger.service
systemctl daemon-reload
systemctl enable --now business-ledger.service
systemctl is-active business-ledger.service
