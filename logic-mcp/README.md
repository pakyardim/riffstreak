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

Bu komut bağımlılıkları kurar, derler, testleri çalıştırır ve RiffStreak'in Gitar Tonu'nu
başlatabilmesi için `~/Library/Application Support/logic-mcp/launch.json` dosyasını yazar.
Gitar Tonu, **RiffStreak** masaüstü uygulamasının içinde, kenar çubuğundaki **Guitar Tone**
sayfasında (⌘T) açılır. RiffStreak açılınca Gitar Tonu sunucusunu (<http://127.0.0.1:4848>)
kendisi başlatır, kapanınca durdurur. RiffStreak'i olmadan, tarayıcıda açılan ayrı bir uygulama
istersen: `./install.sh --app`.

İlk açılışta **Ayarlar** sekmesine bak. Kontrollerin hepsi ✓ olmalı. Değilse yolları oradan düzelt:

| Ayar | Varsayılan |
|---|---|
| Claude Code yolu | `~/.local/bin/claude` (bulunamazsa `PATH`'teki `claude`) |
| Model | boş: Claude Code'un varsayılanı |
| Ton klasörü | `~/Music/Audio Music Apps/Channel Strip Settings/Track` |
| Parça klasörü | `~/Music/Riffstreak` |
| Logic Pro | `/Applications/Logic Pro.app` |
| Port | `4848` |

Ayarlar, eklediğin gitarlar ve akortlar, tonların gitar ayarları (`tones.json`) ve Python ortamı
repoda değil, her Mac'te `~/Library/Application Support/logic-mcp/` altında tutulur. Yani
`git pull` bunları ezmez.

Repo `~/Documents` altındaysa macOS ilk açılışta "RiffStreak, Belgeler klasörüne erişmek istiyor"
diye sorar (RiffStreak her yeniden derlendiğinde tekrar sorabilir). İzin vermezsen Guitar Tone
sayfası açılmaz.

## Kullanım

1. **Ton** sekmesinde gitarını ve şu anki akordunu seç.
2. Şarkıyı yaz, örneğin *Holy Wars, Megadeth, solo*.
3. Ton hazır olunca Logic'te bir audio kanal seç ve kanal şeridinin üstündeki **Setting**
   menüsünden tonun adını seç.
4. Aynı sohbette "gain'i biraz düşür" gibi düzeltmeler isteyebilirsin. **Yeni** yeni bir ton başlatır.

Claude her tonun sonunda hangi manyetiği ve volume/tone ayarını kullanacağını da önerir.
Bu ayarlar tonla birlikte kaydedilir.

### Tonlar

Ton klasöründeki bütün tonlar burada listelenir. Bir tona tıklayınca o tonu hangi manyetik,
volume ve tone ayarıyla çalacağını, ipuçlarını, zinciri, akortları ve Claude'un cevabının
tamamını görürsün. Ayarı **Ayarı düzenle** ile kendin de değiştirebilirsin. Bu özellikten önce
kurulmuş tonlar için **Eski sohbetlerden al**, eski Gitar Tonu sohbetlerini tarar ve
ayarları oradan çıkarır. Kayıtlar `tones.json` dosyasında tutulur, `.cst` dosyalarına dokunulmaz.

### Parçalar (Parça Hazırla)

Sanatçıyı ve parçayı yaz, **İndir**'e bas. Parçanın stüdyo kaydı YouTube'da aranır ve MP3 olarak
`~/Music/Riffstreak/<Sanatçı - Parça>/` klasörüne iner (yanında `song.json`). Yanlış kayıt
seçildiyse diğer adaylardan birinin linkini yapıştırıp tekrar indir. Gitarı Logic'te ayır:
bölgeye sağ tıkla → **Stem Splitter**. İndirilemezse MP3'ü klasöre kendin koyman yeterli.
Sohbette "MP3'ü de indir" demen de olur. `yt-dlp` ve `ffmpeg` gerekir, `./install.sh` bunları
Homebrew ile kurar. İndirilen parçalar kişisel pratik içindir, paylaşma.

### Ton Karşılaştır

Ton referanstan farklı geliyorsa, referans gitarı (Stem Splitter'ın gitar stemi) ve aynı bölümü
kendi tonunla çaldığın kaydı **Ton** sekmesindeki sohbete sürükle. Kısa bir take yeterli,
referans içindeki yeri otomatik bulunur. Claude farkı ölçer (bantlar, alt bölge sönümü,
distortion yoğunluğu, sıkıştırma, gate, stereo genişlik) ve tonu buna göre günceller. Rapor ve
fark grafiği `~/Library/Application Support/logic-mcp/compare/` altına yazılır. Analiz,
`./install.sh`'in kurduğu Python ortamında (numpy, matplotlib) çalışır. Elle çalıştırmak için:

```sh
~/Library/Application\ Support/logic-mcp/venv/bin/python analysis/compare_tone.py referans.wav benimki.wav --out rapor/
```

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
  `describe_gojira`, `build_tone`, `guitar_settings`, `list_tones`, `prepare_song`, `list_songs`,
  `compare_tone`.
- `src/tones.ts`: her tonun gitar ayarları ve notları (`tones.json`), eski sohbetlerden içe aktarma.
- `src/songs.ts`: Parça Hazırla (yt-dlp ile arama ve MP3 indirme, `song.json`).
- `src/compare.ts` + `analysis/compare_tone.py`: Ton Karşılaştır.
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
npm test    # 9 test: format, katalog, transpose, ton üretimi, gitar/akort kütüphanesi, gitar ayarları, parça arama
```
