#!/bin/bash
# Run as root on a fresh Ubuntu host. Only the TLS proxy and ACME renewal need root.
set -euo pipefail
IP=$1
ACCOUNT=$2
[[ $IP =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
id "$ACCOUNT" >/dev/null
[ "$(id -u)" = 0 ]
base=/opt/transmit-server
site=/etc/nginx/sites-available/transmit
if [ -d /etc/nginx ] && [ ! -f "$base/managed" ]; then
    echo 'Existing Nginx configuration detected. Please integrate manually.'
    exit 1
fi
install -d -m 755 "$base" /var/www/transmit-acme
touch "$base/managed"
export DEBIAN_FRONTEND=noninteractive
apt-get -qq update
apt-get install -y --no-install-recommends nginx python3-venv ca-certificates
loginctl enable-linger "$ACCOUNT"
if [ -L /etc/nginx/sites-enabled/default ] && [ "$(readlink -f /etc/nginx/sites-enabled/default)" = /etc/nginx/sites-available/default ]; then
    unlink /etc/nginx/sites-enabled/default
fi
cat > "$site" <<'EOF'
server {
    listen 80 default_server;
    server_name _;
    access_log off;
    location ^~ /.well-known/acme-challenge/ { root /var/www/transmit-acme; }
    location / { return 404; }
}
EOF
ln -sfn "$site" /etc/nginx/sites-enabled/transmit
nginx -t
systemctl enable --now nginx
systemctl reload nginx
python3 -m venv "$base/certbot"
"$base/certbot/bin/pip" install -q --only-binary=:all: -i https://mirrors.cloud.tencent.com/pypi/simple 'certbot>=5.4,<6' ||
    "$base/certbot/bin/pip" install --only-binary=:all: 'certbot>=5.4,<6'
cat > "$base/https.conf" <<EOF
server {
    listen 443 ssl default_server;
    server_name $IP;
    ssl_certificate /etc/letsencrypt/live/$IP/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$IP/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    access_log off;
    client_max_body_size 9m;
    client_body_timeout 120s;
    if (\$host != "$IP") { return 421; }
    location / {
        proxy_pass http://127.0.0.1:17891;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 180s;
    }
}
EOF
cat > "$base/certificate" <<EOF
#!/bin/bash
set -eu
if [ ! -f /etc/letsencrypt/live/$IP/fullchain.pem ]; then
    "$base/certbot/bin/certbot" certonly --webroot -w /var/www/transmit-acme --ip-address "$IP" --preferred-profile shortlived --cert-name "$IP" --non-interactive --agree-tos --register-unsafely-without-email
else
    "$base/certbot/bin/certbot" renew --cert-name "$IP" --quiet --no-random-sleep-on-renew --deploy-hook "systemctl reload nginx"
fi
if [ ! -e /etc/nginx/sites-enabled/transmit-https ]; then
    ln -s "$base/https.conf" /etc/nginx/sites-enabled/transmit-https
    nginx -t
    systemctl reload nginx
fi
EOF
chmod 755 "$base/certificate"
cat > /etc/systemd/system/transmit-cert.service <<EOF
[Unit]
Description=Transmit IP TLS certificate
After=network-online.target nginx.service
[Service]
Type=oneshot
ExecStart=$base/certificate
EOF
cat > /etc/systemd/system/transmit-cert.timer <<'EOF'
[Unit]
Description=Check Transmit certificate twice a day
[Timer]
OnCalendar=*-*-* 03,15:20:00
RandomizedDelaySec=15m
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now transmit-cert.timer
systemctl start transmit-cert.service || { journalctl -u transmit-cert.service --no-pager -n 16; exit 1; }
echo 'Transmit HTTPS is ready.'
