#!/usr/bin/env bash
# Prépare l'archive du SITE DE FORMATION (application en mode démo) :
#   deploy/mm-stockpro-formation.zip  application React compilée SANS adresse d'API :
#                                     données fictives dans le navigateur, connexion rapide
#                                     par rôle (mot de passe demo1234). Ni PHP ni base requis.
# À installer sur un sous-domaine distinct de la production,
# par exemple stockpro-formation.mmconsultingtg.com (voir le Guide technique, chapitre 9).
#
# Usage : scripts/build-formation.sh
# Prérequis : Node 20+, zip.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/deploy"
WORK="$(mktemp -d)"
APP="$WORK/mm-stockpro-formation"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$OUT"
rm -f "$OUT/mm-stockpro-formation.zip"

echo "==> Application React en mode démo (site de formation)"
# Aucune variable de backend : l'application démarre en mode démo
(cd "$ROOT/frontend" && npm ci --silent && env -u VITE_API_URL -u VITE_SUPABASE_URL -u VITE_SUPABASE_ANON_KEY \
  npx vite build --mode production --outDir "$APP" --emptyOutDir >/dev/null)
find "$APP" -name '*.map' -delete
cp "$ROOT/scripts/formation/.htaccess" "$APP/.htaccess"
printf 'User-agent: *\nDisallow: /\n' > "$APP/robots.txt"

(cd "$WORK" && zip -qr "$OUT/mm-stockpro-formation.zip" mm-stockpro-formation)
ls -lh "$OUT/mm-stockpro-formation.zip"
echo "Archive prête : deploy/mm-stockpro-formation.zip (site de formation, mode démo)."
