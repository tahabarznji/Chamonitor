#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
glib-compile-schemas --strict --targetdir="$tmp" ../schemas
export GSETTINGS_SCHEMA_DIR="$tmp" GSETTINGS_BACKEND=memory TZ=Europe/London
mkdir "$tmp/card1-HDMI-A-1" "$tmp/card2-HDMI-A-1"
for card in card1 card2; do
    ln -s ../../../i2c-14 "$tmp/$card-HDMI-A-1/ddc"
    echo connected > "$tmp/$card-HDMI-A-1/status"
done
cat > "$tmp/ddcutil" <<'FAKE'
#!/bin/sh
echo "$*" >> "$0.log"
case "$*" in
    '--bus 14 --terse getvcp 10 12 62')
        printf 'VCP 10 C 30 200\nVCP 12 C 40 100\nVCP 62 ERR\n'
        exit 1 ;;
    '--bus 14 setvcp 62 '*|'--bus 14 setvcp 10 0') exit 1 ;;
esac
FAKE
chmod +x "$tmp/ddcutil"
gjs -m test.js "$tmp"
