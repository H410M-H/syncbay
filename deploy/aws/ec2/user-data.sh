#!/bin/bash
# EC2 user-data: Docker + Compose + repo checkout. Secrets are filled in
# afterwards via SSM Session Manager (never in user-data, which is readable
# from instance metadata).
set -euxo pipefail

if command -v dnf >/dev/null 2>&1; then
  dnf install -y docker git curl
  systemctl enable --now docker
  mkdir -p /usr/local/lib/docker/cli-plugins
  ARCH=$(uname -m | sed 's/x86_64/x86_64/;s/aarch64/aarch64/')
  curl -fsSL "https://github.com/docker/compose/releases/download/v2.29.7/docker-compose-linux-${ARCH}" \
    -o /usr/local/lib/docker/cli-plugins/docker-compose
  chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
else
  apt-get update
  apt-get install -y docker.io docker-compose-v2 git curl
  systemctl enable --now docker
fi

# 4 GiB swap for 1 GiB-RAM free-tier builds (idempotent).
if [ ! -f /swapfile-syncbay ]; then
  fallocate -l 4G /swapfile-syncbay || dd if=/dev/zero of=/swapfile-syncbay bs=1M count=4096
  chmod 600 /swapfile-syncbay
  mkswap /swapfile-syncbay
  swapon /swapfile-syncbay
  echo '/swapfile-syncbay none swap sw 0 0' >> /etc/fstab
fi

[ -d /opt/syncbay/.git ] || git clone --depth 1 https://github.com/H410M-H/syncbay.git /opt/syncbay

install -d -m 700 /etc/syncbay
if [ ! -f /etc/syncbay/runner.env ]; then
  install -m 600 /opt/syncbay/deploy/aws/ec2/runner.env.example /etc/syncbay/runner.env
fi
echo "Fill /etc/syncbay/runner.env via SSM, then: bash /opt/syncbay/deploy/aws/ec2/deploy.sh"
