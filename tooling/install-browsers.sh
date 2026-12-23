#!/usr/bin/env bash
# Installs Playwright browsers and their system packages on a hosted Linux runner.
# usage: install-browsers.sh <browser>...
#
# The package mirror that hosted runners use first sometimes sends less than
# 100 kB/s, which turns a few seconds into 20 minutes. The packages are therefore
# downloaded first, with a time limit. Whatever is missing after that comes from
# Ubuntu's own servers.
set -euo pipefail

seconds=${ASKR_PACKAGE_SECONDS:-60}
download_only=/etc/apt/apt.conf.d/99-askr-download-only
mirrors=/etc/apt/apt-mirrors.txt

# A download can be stopped at any time. An installation cannot: it would leave
# packages half configured.
echo 'APT::Get::Download-Only "true";' | sudo tee "$download_only" > /dev/null
if ! sudo timeout --kill-after=10 "$seconds" env "PATH=$PATH" npx playwright install-deps "$@"; then
  echo "::warning::The package download took over ${seconds}s. Using Ubuntu's own servers for the rest."
  if [[ -f $mirrors ]]; then sudo sed -i '/azure\.archive\.ubuntu\.com/d' "$mirrors"; fi
fi
sudo rm "$download_only"

npx playwright install --with-deps "$@"
