#!/bin/sh
set -eu
mkdir -p dist
cp server.js package.json package-lock.json run.sh dist/
cp -R public dist/public
date +%s > dist/deploy-time.txt
if [ -f seed-data.json ]; then cp seed-data.json dist/seed-data.json; fi
if [ -f secrets.json ]; then cp secrets.json dist/secrets.json; fi
chmod 755 dist/run.sh
