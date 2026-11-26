# Gitar Tonu (logic-mcp)

Şarkıyı yaz, gitarını ve akordunu seç: Logic Pro'da o şarkının tonunu kuran bir kanal şeridi
(channel strip) birkaç saniyede hazır olsun. Ton, Claude tarafından Neural DSP **Archetype Gojira X**
etrafında Logic'in kendi pluginleriyle (Noise Gate, Pedalboard, Channel EQ, Compressor, delay,
reverb, …) kurulur. Gitarın akordu ile şarkının akordu arasındaki fark Gojira X'in Transpose
ayarına otomatik yazılır.

## Gerekenler

- macOS ve **Logic Pro** (11.2 ile denendi)
- **Archetype Gojira X** (lisanslı, Audio Unit olarak kurulu)
- **Node.js 20+**: <https://nodejs.org>
- **Claude Code**, giriş yapılmış: <https://claude.com/claude-code>. Terminal'de `claude` yazınca
  açılıyor olmalı. Uygulama sohbeti Claude Code üzerinden çalıştırır, ayrı bir API anahtarı
  gerekmez.

## Kurulum

```sh
cd logic-mcp
./install.sh
```

Bu komut bağımlılıkları kurar, derler, testleri çalıştırır ve **Gitar Tonu** uygulamasını
`~/Applications` klasörüne ve Masaüstüne ekler. Uygulamayı açınca tarayıcıda
<http://127.0.0.1:4848> açılır.

İlk açılışta **Ayarlar** sekmesine bak. Kontrollerin hepsi ✓ olmalı. Değilse yolları oradan düzelt:

| Ayar | Varsayılan |
|---|---|
| Claude Code yolu | `~/.local/bin/claude` (bulunamazsa `PATH`'teki `claude`) |
| Model | boş: Claude Code'un varsayılanı |
| Ton klasörü | `~/Music/Audio Music Apps/Channel Strip Settings/Track` |
| Logic Pro | `/Applications/Logic Pro.app` |
| Port | `4848` |

Ayarlar, eklediğin gitarlar ve akortlar repoda değil, her Mac'te
`~/Library/Application Support/logic-mcp/` altında tutulur. Yani `git pull` bunları ezmez.

## Kullanım

1. **Ton** sekmesinde gitarını ve şu anki akordunu seç.
2. Şarkıyı yaz, örneğin *Holy Wars, Megadeth, solo*.
3. Ton hazır olunca Logic'te bir audio kanal seç ve kanal şeridinin üstündeki **Setting**
   menüsünden tonun adını seç.
4. Aynı sohbette "gain'i biraz düşür" gibi düzeltmeler isteyebilirsin. **Yeni** yeni bir ton başlatır.

Claude her tonun sonunda hangi manyetiği ve volume/tone ayarını kullanacağını da önerir.

**Gitarlar ve akortlar** sekmesinden kendi gitarını (tel sayısı, manyetikler, aktif/pasif,
kontroller) ve akortlarını ekleyebilirsin. Transpose, 6. tele göre hesaplanır.

## Claude Code içinden kullanmak (isteğe bağlı)

Arayüz olmadan, doğrudan Claude Code'la da çalışır:

```sh
./install.sh --mcp     # logic-mcp'yi Claude Code'a kullanıcı düzeyinde ekler
```

ya da bu klasörde `claude` çalıştır (`.mcp.json` sunucuyu tanıtır). Ardından "Holy Wars,
Megadeth, ana riff tonunu kur" demen yeterli.

## Güncelleme

```sh
git pull
cd logic-mcp && npm ci && npm run build
```

## Nasıl çalışıyor

- `src/server.ts`: MCP sunucusu. Araçlar: `list_guitars`, `list_plugins`, `describe_plugin`,
  `describe_gojira`, `build_tone`.
- `src/app.ts` + `ui/`: yerel uygulama. Sohbeti `claude -p` ile bu MCP sunucusuna bağlı
  çalıştırır.
- `src/cst.ts`: `.cst` dosyaları art arda dizilmiş bloklardan (chunk) oluşur ve her plugin bir
  bloktur. Logic pluginleri `.pst` durumlarını (parametre başına bir float), Gojira X ise JUCE XML
  durumunu taşır. Bloklar Logic'in fabrika kanal şeritlerinden alınır, değerleri yazılır ve
  istenen sırayla dizilir.
- `src/catalog.ts`: Mac'teki Logic kurulumundan plugin kataloğu çıkarır (parametre adları,
  aralıklar, presetler). Katalog `~/Library/Caches/logic-mcp` altında önbelleğe alınır.
- `guitars/`, `tunings/`: hazır gitarlar ve akortlar.
- `research/`: formatı çözmek için kullanılan Python betikleri.

```sh
npm test    # 5 test: format, katalog, transpose, ton üretimi, gitar/akort kütüphanesi
```
