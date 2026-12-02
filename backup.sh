#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p backups
cp data/bouffonades.json "backups/bouffonades-$(date +%Y-%m-%d-%H%M).json"
find backups -name 'bouffonades-*.json' -mtime +30 -delete
