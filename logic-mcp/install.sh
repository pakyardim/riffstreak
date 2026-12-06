#!/bin/zsh
# Gitar Tonu kurulumu: bağımlılıkları kurar, derler ve RiffStreak'in Gitar Tonu'nu başlatabilmesi
# için launch.json yazar. Gitar Tonu, RiffStreak'in "Guitar Tone" sayfasında açılır.
# Kullanım: ./install.sh            (RiffStreak içinden kullanım)
#           ./install.sh --mcp      (ayrıca Claude Code'a logic-mcp'yi kullanıcı düzeyinde ekler)
#           ./install.sh --app      (ayrıca tarayıcıda açılan ayrı "Gitar Tonu" uygulamasını kurar)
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

echo "→ Parça Hazırla için yt-dlp ve ffmpeg"
if [[ -x /opt/homebrew/bin/yt-dlp || -x /usr/local/bin/yt-dlp ]] && [[ -x /opt/homebrew/bin/ffmpeg || -x /usr/local/bin/ffmpeg ]]; then
  echo "  kurulu"
elif command -v brew >/dev/null; then
  brew install yt-dlp ffmpeg || echo "  kurulamadı; Parça Hazırla için: brew install yt-dlp ffmpeg"
else
  echo "  Homebrew yok. Parça Hazırla için yt-dlp ve ffmpeg gerekli (https://brew.sh, sonra brew install yt-dlp ffmpeg)."
fi

echo "→ Ton Karşılaştır için Python ortamı"
DATA="${LOGIC_MCP_DATA_DIR:-$HOME/Library/Application Support/logic-mcp}"
PY="$(command -v python3 || true)"
if [[ -n "$PY" ]]; then
  mkdir -p "$DATA"
  [[ -x "$DATA/venv/bin/python" ]] || "$PY" -m venv "$DATA/venv"
  if "$DATA/venv/bin/pip" install -q --disable-pip-version-check --upgrade numpy matplotlib; then
    echo "  numpy + matplotlib hazır ($DATA/venv)"
  else
    echo "  Python paketleri kurulamadı; Ton Karşılaştır çalışmaz"
  fi
else
  echo "  python3 bulunamadı; Ton Karşılaştır atlandı"
fi

echo "→ RiffStreak için başlatma bilgisi: $DATA/launch.json"
"$NODE" -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ node: process.argv[2], dir: process.argv[3] }, null, 2) + "\n")' "$DATA/launch.json" "$NODE" "$DIR"

if [[ " $* " == *" --app "* ]]; then
  APP="$HOME/Applications/Gitar Tonu.app"
  echo "→ Ayrı uygulama oluşturuluyor: $APP"
  mkdir -p "$HOME/Applications"
  rm -rf "$APP"
  osacompile -o "$APP" -e "do shell script \"cd \" & quoted form of \"$DIR\" & \" && nohup \" & quoted form of \"$NODE\" & \" dist/app.js --open > /tmp/gitar-tonu.log 2>&1 &\""
fi

if [[ " $* " == *" --mcp "* ]]; then
  if command -v claude >/dev/null; then
    claude mcp remove --scope user logic-mcp >/dev/null 2>&1 || true
    claude mcp add --scope user logic-mcp -- "$NODE" "$DIR/dist/server.js"
    echo "→ Claude Code'a logic-mcp eklendi"
  else
    echo "Claude Code (claude) bulunamadı, MCP kaydı atlandı."
  fi
fi

echo
echo "Hazır. RiffStreak'i aç, kenar çubuğundan Guitar Tone'u seç (⌘T)."
echo "İlk açılışta Gitar Tonu'nun Ayarlar sekmesindeki kontrollerin hepsi ✓ olmalı."
