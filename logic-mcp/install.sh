#!/bin/zsh
# Gitar Tonu kurulumu: bağımlılıkları kurar, derler ve "Gitar Tonu" uygulamasını oluşturur.
# Kullanım: ./install.sh            (uygulama ~/Applications ve Masaüstü'ne)
#           ./install.sh --mcp      (ayrıca Claude Code'a logic-mcp'yi kullanıcı düzeyinde ekler)
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

NODE="$(command -v node || true)"
if [[ -z "$NODE" ]]; then
  echo "Node.js bulunamadı. https://nodejs.org adresinden (20 veya üstü) kur ve tekrar çalıştır."; exit 1
fi
MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
if (( MAJOR < 20 )); then echo "Node.js 20 veya üstü gerekli (şu an $("$NODE" -v))."; exit 1; fi

echo "→ Bağımlılıklar kuruluyor"
npm ci --no-audit --no-fund
echo "→ Derleniyor"
npm run build
echo "→ Testler"
npm test >/dev/null && echo "  testler geçti"

APP="$HOME/Applications/Gitar Tonu.app"
echo "→ Uygulama oluşturuluyor: $APP"
mkdir -p "$HOME/Applications"
rm -rf "$APP"
osacompile -o "$APP" -e "do shell script \"cd \" & quoted form of \"$DIR\" & \" && nohup \" & quoted form of \"$NODE\" & \" dist/app.js --open > /tmp/gitar-tonu.log 2>&1 &\""
rm -rf "$HOME/Desktop/Gitar Tonu.app"
ln -s "$APP" "$HOME/Desktop/Gitar Tonu.app"

if [[ "$1" == "--mcp" ]]; then
  if command -v claude >/dev/null; then
    claude mcp remove --scope user logic-mcp >/dev/null 2>&1 || true
    claude mcp add --scope user logic-mcp -- "$NODE" "$DIR/dist/server.js"
    echo "→ Claude Code'a logic-mcp eklendi"
  else
    echo "Claude Code (claude) bulunamadı, MCP kaydı atlandı."
  fi
fi

echo
echo "Hazır. Masaüstündeki ya da Spotlight'taki \"Gitar Tonu\" uygulamasını aç."
echo "İlk açılışta Ayarlar sayfasındaki kontrollerin hepsi ✓ olmalı."
