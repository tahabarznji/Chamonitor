#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
glib-compile-schemas --strict --dry-run schemas
mkdir -p ../dist
gnome-extensions pack --force --out-dir=../dist --extra-source=core.js \
    --extra-source=monitor.js --extra-source=../Resources/MenuIcon@2x.png \
    --schema=schemas/org.gnome.shell.extensions.chamonitor.gschema.xml .
