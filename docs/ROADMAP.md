# Riffstreak yol haritası

Yeni bir parçaya çalışmayı tek yerden ve olabildiğince otomatik yapmak:
parçayı bul → indir → Logic projesini kur → gitarı ayır → tonu kur → tonu referansa göre düzelt → çal ve pratik et.

Durum işaretleri: ✅ var · 🟡 kısmen var · ⬜ yapılacak

---

## ▶ Sıradaki iş (devir notu, buradan devam et)

> Bu bölüm, işi devralan kişi ya da agent için. Son güncelleme: 2026-12-04.
> Kullanıcı Türkçe konuşuyor, yanıtlar Türkçe. Silme ya da üzerine yazma gibi geri dönüşü zor adımlardan önce kullanıcıya sor.

**Yapılanlar**
- Repo `~/Documents/GitHub/riffstreak`'e taşındı, `riffstreak-logic-mcp` worktree'si kaldırıldı.
- Bu yol haritası yazıldı.
- 2026-12-04:
  - Gitar Tonu repodaki koddan yeniden kuruldu (`./install.sh --mcp`). Başlatıcı, `mcp.json` ve Claude Code'daki `logic-mcp` kaydı artık `~/Documents/GitHub/riffstreak/logic-mcp`'yi gösteriyor. Ayarlar sekmesindeki 8 kontrolün hepsi ✓.
  - `yt-dlp` ve `ffmpeg` brew ile kuruldu. Ton Karşılaştır için Python ortamı (`numpy`, `matplotlib`): `~/Library/Application Support/logic-mcp/venv`. `install.sh` artık ikisini de kuruyor.
  - **Tonlar sayfası (kullanıcının yeni isteği)**: Gitar Tonu'nun her tonda verdiği gitar ayarı (manyetik, volume, tone, ipuçları) artık kaydediliyor. `build_tone`'a `guitar_settings` alanı eklendi, uygulama Claude'un cevabını da tonla saklıyor. Kayıtlar `~/Library/Application Support/logic-mcp/tones.json` dosyasında. Uygulamada **Tonlar** sekmesi: ton klasöründeki tonlar listelenir, tıklayınca ayarlar, zincir, akort ve cevabın tamamı görünür, ayar elle de düzenlenebilir. Eski 21 tonun ayarı eski Claude Code sohbetlerinden (`~/.claude/projects/*logic-mcp/*.jsonl`) içe aktarıldı. Ayarı olmayanlar: Powerslave (o sohbette ayar verilmemiş), Autonomy Lost (sohbetle kurulmamış). Ton klasöründen silinmiş 6 tonun kaydı listenin sonunda soluk görünüyor.
  - **Parça Hazırla v0**: `prepare_song`/`list_songs` araçları ve **Parçalar** sekmesi. YouTube'da stüdyo kaydını arar (Topic kanalı / official audio önde, live/cover gibi sonuçlar geride), MP3'ü `~/Music/Riffstreak/<Sanatçı - Parça>/` klasörüne indirir, `song.json` yazar, diğer adayları gösterir. Knocked Loose – Counting Worms ile denendi: 12 saniyede doğru kayıt indi.
  - **Kullanıcının kararı: stem ayırma yapılmayacak.** Logic'in Stem Splitter'ı çok iyi, başka bir şey istemiyor. Demucs planı iptal. Stem Splitter'ın betik API'si yok, kullanıcı gitarı Logic'te kendisi ayırıyor.
  - **Ton Karşılaştır v0 + v1**: `logic-mcp/analysis/compare_tone.py` (bant farkları, alt bölge sönümü, spektral düzlük, dinamik, gate, stereo, fark grafiği) ve `compare_tone` MCP aracı. Kısa bir take referansın içinde otomatik bulunuyor. Ton sekmesindeki sohbete ses dosyası sürükle-bırak eklendi. Parçadan filtrelenmiş bir kesitle denendi: konumu (20,0 sn) ve bant farklarını doğru buldu. **Gerçek bir gitar kaydıyla henüz denenmedi.**
  - Testler 5'ten 9'a çıktı, hepsi geçiyor.
- Commit'lenmemiş dosyalar: `docs/ROADMAP.md`, `CLAUDE.md`, `logic-mcp` altındaki bütün bu değişiklikler ve (önceden var olan) `libs/ui-shared/src/lib/ui-shared.ts`. Commit atmadan ya da paylaşmadan önce kullanıcıya sor.

- Kullanıcı macOS'un Belgeler klasörü iznini verdi, `Gitar Tonu.app` açılıyor, 8 kontrolün hepsi ✓.
- Eski `~/Documents/logic-mcp` kullanıcının onayıyla silindi (2026-12-04).
- **Gitar Tonu RiffStreak'e gömüldü (kullanıcının isteği, 2026-12-04)**: Ayrı açmak istemiyor. Bölüm 4'ün ilk, basit adımı:
  - `apps/desktop`: kenar çubuğunda "Tone › Guitar Tone" (⌘T), `pages/tone-page.tsx` Gitar Tonu arayüzünü iframe ile `http://127.0.0.1:4848`'ten gösteriyor. Sayfa bir kez açılınca arka planda açık kalıyor, sohbet kaybolmuyor.
  - `src-tauri/src/tone.rs`: RiffStreak açılınca `node dist/app.js`'i başlatıyor, kapanınca durduruyor. Node ve `logic-mcp` yolu `~/Library/Application Support/logic-mcp/launch.json`'dan geliyor, onu `install.sh` yazıyor. Log: `/tmp/gitar-tonu.log`.
  - `install.sh` artık ayrı `Gitar Tonu.app`'i sadece `--app` ile kuruyor. `~/Applications/Gitar Tonu.app` ve masaüstündeki kısayolu silindi.
  - RiffStreak `pnpm build:app` ile derlendi, `/Applications/RiffStreak.app`'in üstüne yazıldı. Masaüstündeki eski alias yerine `~/Desktop/RiffStreak.app` → `/Applications/RiffStreak.app` symlink'i var.
  - macOS, RiffStreak'in `~/Documents`'a erişimi için izin istiyor (repo orada). İzin verilene kadar Gitar Tonu sunucusu `uv_cwd`'de bekliyor, sayfa "did not start" gösteriyor. İzinden sonra sayfadaki Reload yeterli. Ad-hoc imzalı her yeni derlemede izin tekrar sorulabilir.
  - `apps/desktop` Emirhan'ın kodu. Bu değişiklikler henüz commit'lenmedi, Emirhan'a gösterilmeli.

**Sıradaki adımlar (sırayla)**

1. Ton Karşılaştır'ı gerçek kayıtla denemek: Counting Worms'u Logic'te Stem Splitter ile ayır, gitar stemini ve aynı riffi kullanıcının tonuyla çaldığı kaydı sohbete sürükle. Eşikleri ve cümleleri sonuca göre ayarla.
2. Tempo tahmini (2.3) `song.json`'a: `librosa` ya da basit bir beat tracker. Logic'in Smart Tempo'su da kullanılabilir.
3. Logic şablon projesi + AppleScript ile projeyi açma (bölüm 2, adım 3). Önce sadece "şablonu kopyala, aç, MP3'ü içe aktar". Stem Splitter'ı UI otomasyonuyla tetiklemek denenebilir ama kırılgan, olmazsa kullanıcı elle yapar.
4. Ortak uygulama (bölüm 4). Başlamadan önce Emirhan'la (`apps/desktop`'un sahibi) konuşulmalı.

**Kullanıcının istekleri, kendi ağzından özet**
- Bir parçaya çalışacağı zaman (ör. Knocked Loose) Logic projesi, ton ve MP3 hazır olsun. Mümkün olan her şey otomatik olsun, özellikle **MP3 indirme**. İndirilemiyorsa klasöre koyması yeterli, dosyayı kendisi ekler.
- Logic'in Stem Splitter'ı ile gitarı ayırıp susturuyor, üstüne çalıyor.
- İndirilen ya da üretilen ton bazen yetersiz kalıyor ("yeterince çalgılamıyor", "bir efekt eksik gibi"). Farkı anlatamıyor ama duyunca net. Kendi tonunu ve referans gitar stemini ses dosyası olarak verip sistemin farkı bulmasını ve tonu düzeltmesini istiyor: **geri bildirim döngüsü**.
- Riffstreak (Emirhan'ın pratik uygulaması) ile Gitar Tonu tek bir uygulamada, sekmeler hâlinde birleşsin.

---

## 0. Şu anki durum (Aralık 2026)

### Repodaki parçalar

| Parça | Ne yapıyor | Teknoloji | Kim |
|---|---|---|---|
| `apps/desktop` | **Riffstreak** masaüstü uygulaması: parça kütüphanesi, nota takibiyle pratik, take kaydı (Logic açıksa Logic'in sesini, değilse ses girişini kaydeder, backing track'i de birlikte kaydeder), geçmiş | Tauri (Rust) + React | Emirhan |
| `apps/api-hub` | Sunucu tarafı (oturumlar vb.) | NestJS + Prisma | Emirhan |
| `apps/api-ml` | ML servisi (ses sınıflandırma) | Python / Poetry | Osman + Emirhan |
| `libs/practice-engine` | Nota algılama, hizalama, puanlama | Saf TS | Emirhan |
| `libs/ui-shared`, `libs/db-main` | Ortak UI ve veritabanı | TS | — |
| `logic-mcp` | **Gitar Tonu**: şarkı adı + gitar + akort → Logic Pro channel strip (`.cst`), Archetype Gojira X etrafında. Sekmeler: Ton (sohbet), Tonlar (kayıtlı tonlar ve gitar ayarları), Parçalar (Parça Hazırla), Gitarlar ve akortlar, Ayarlar. MCP sunucusu + `127.0.0.1:4848`'de yerel web arayüzü, sohbet motoru Claude Code | Node + vanilla JS (+ Python analiz) | Osman |

Ayrı repo: `pakyardim/gojira-tone-builder` (yerelde `~/Documents/GitHub/gojira-tone-builder`). Tarayıcıda çalışan,
Gemini destekli Gojira X preset / `.pst` / `.cst` üreticisi. İşlevi `logic-mcp` ile büyük ölçüde örtüşüyor.

### Bu Mac'teki kopyalar ve yollar

| Yol | Ne | Karar |
|---|---|---|
| `~/Documents/GitHub/riffstreak` | Ana klon (`main`). Kullanıcının bütün repoları `~/Documents/GitHub` altında, IntelliJ ile açılıyor | ✅ 2026-12-04'te `~/WebstormProjects/riffstreak`'ten buraya taşındı |
| ~~`~/WebstormProjects/riffstreak-logic-mcp`~~ | Aynı reponun `feat/logic-mcp` dalındaki git worktree'siydi. Dal `main`'e tamamen merge edilmişti | ✅ Kaldırıldı (dal GitHub'da duruyor) |
| ~~`~/Documents/logic-mcp`~~ | `logic-mcp`'nin ilk hali, remote'u olmayan yerel git reposuydu | ✅ 2026-12-04'te silindi |
| ~~`~/Applications/Gitar Tonu.app`~~ | Ayrı AppleScript başlatıcıydı | ✅ 2026-12-04'te silindi, Gitar Tonu artık RiffStreak'in içinde (`./install.sh --app` ile geri kurulabilir) |
| `~/Library/Application Support/logic-mcp/` | Gitar Tonu ayarları, gitarlar, akortlar, `mcp.json`, `tones.json` (tonların gitar ayarları), `venv/` (Ton Karşılaştır), `compare/` (raporlar), `uploads/` (sohbete sürüklenen dosyalar) | Kalır (repodan bağımsız) |
| `~/Music/Riffstreak/` | Parça Hazırla klasörleri (MP3 + `song.json`) | Kalır |
| `~/.claude/projects/*logic-mcp/` | Gitar Tonu sohbetlerinin Claude Code kayıtları. "Eski sohbetlerden al" bunları okur | Kalır |
| `~/Music/Audio Music Apps/Channel Strip Settings/Track` | Üretilen tonlar (`.cst`) | Kalır |
| `/Applications/RiffStreak.app` (+ `~/Desktop/RiffStreak.app` symlink'i) | Kurulu Riffstreak masaüstü uygulaması, Guitar Tone sayfası dahil | 2026-12-04'te repodan derlenip üstüne yazıldı |
| `~/Library/Application Support/logic-mcp/launch.json` | RiffStreak'in Gitar Tonu'nu başlatmak için okuduğu Node ve `logic-mcp` yolu | `install.sh` yazar |
| `/Applications/Logic Pro.app` | Logic Pro 11.2 (Stem Splitter gitar ve piyano ayırabiliyor) | — |

Araçlar: `yt-dlp` ve `ffmpeg` kurulu (brew, 2026-12-04).

---

## 1. Toparlama

- ✅ Repoyu `~/Documents/GitHub/riffstreak`'e taşı, IntelliJ'de oradan aç. (2026-12-04)
- ✅ `riffstreak-logic-mcp` worktree'sini kaldır. (2026-12-04)
- ✅ `riffstreak/logic-mcp` içinde `./install.sh` ve `./install.sh --mcp` çalıştır: Gitar Tonu uygulaması ve MCP ayarı repodaki koda dönsün. (2026-12-04)
- ✅ `~/Documents/logic-mcp`'yi sil. (2026-12-04, kullanıcının onayıyla)
- ⬜ `gojira-tone-builder` ile `logic-mcp`'nin ilişkisini netleştir: biri diğerine mi katılacak, yoksa `.pst`/preset dışa aktarma kodu `logic-mcp`'ye mi taşınacak?

---

## 2. Yeni parça hazırlama ("Parça Hazırla")

Hedef: "Knocked Loose – Counting Worms" yazınca şunlar hazır olsun:

```
~/Music/Riffstreak/Knocked Loose - Counting Worms/
  Knocked Loose - Counting Worms.mp3  # indirilen parça            ✅
  song.json             # kaynak linki, adaylar, tonlar, notlar   ✅ (tempo, akort ⬜)
  Counting Worms.logicx # Logic projesi: parça + ton yüklü gitar kanalı   ⬜
```
Stemler Logic'in içinde, Stem Splitter ile çıkar (kullanıcı yapar). Ton dosyaları kopyalanmaz,
Logic'in Setting menüsünde zaten duruyorlar; `song.json` sadece adlarını tutar.

### Adımlar ve ne kadar otomatik olabilir

| # | Adım | Nasıl | Otomasyon |
|---|---|---|---|
| 2.1 | Parçayı bul | YouTube araması (`yt-dlp "ytsearch5:<sanatçı> <parça> official audio"`), adayları göster, kullanıcı seçsin ya da en iyi eşleşmeyi al (süre, "official audio", kanal adı) | Tam |
| 2.2 | İndir | `yt-dlp -x --audio-format mp3`. Kişisel pratik içindir; indirilen dosyalar paylaşılmaz. Çalışmazsa kullanıcı dosyayı klasöre kendisi koyar | ✅ Tam |
| 2.3 | Tempo ve akort | Tempo: `librosa`/`essentia` beat tracking ya da Logic'in Smart Tempo'su. Akort: zaten Gitar Tonu'da Claude karar veriyor | Tam (tahmin) |
| 2.4 | Ton | Mevcut `build_tone` (logic-mcp). `song.json` parçanın tonlarını adıyla listeler | ✅ Var |
| 2.5 | Gitarı ayır | **Sadece Logic 11.2 Stem Splitter** (kullanıcının kararı, 2026-12-04: Demucs ya da başka bir ayırıcı kullanılmayacak). Betik API'si yok; kullanıcı bölgeye sağ tık → Stem Splitter ile yapar. İleride UI otomasyonuyla denenebilir | Elle |
| 2.6 | Logic projesi | Logic'in betik API'si yok. Yol: hazır bir **şablon proje** (`.logicx`: gitar kanalı, backing kanalı, tempo) kopyala → `open` ile aç → AppleScript + System Events ile ses dosyalarını içe aktar (File › Import › Audio File), gitar kanalına tonu yükle, tempoyu ayarla | Yarı (UI otomasyonu kırılgan) |
| 2.7 | Gitarı sustur, üstüne çal | Şablonda gitar stemi sessiz başlar; backing kanalı açık | Tam (şablonla) |
| 2.8 | Riffstreak'e ekle | Logic'ten dışa aktarılan gitarsız miks Riffstreak'te backing track olur; take kayıtları zaten backing'le birlikte tutuluyor | ⬜ |

Kullanıcıya kalan: aday parça yanlışsa doğrusunu seçmek, gitarı Stem Splitter ile ayırmak.

### Uygulama sırası
1. ✅ `logic-mcp`'ye `prepare_song` ve `list_songs` araçları: 2.1 + 2.2 + klasör yapısı + `song.json`. (2026-12-04)
2. ~~Demucs ile `separate_stems`~~: iptal, kullanıcı Logic'in Stem Splitter'ını kullanıyor.
3. ⬜ Logic şablon projesi + `open_in_logic` (AppleScript). Önce sadece "projeyi aç + dosyaları içe aktar", sonra ton yükleme.
4. 🟡 Gitar Tonu arayüzünde **Parçalar** sekmesi: sanatçı + parça (+ isteğe bağlı link) → indir, diğer adaylar, parçanın tonları. "Logic'te aç" düğmesi 3. adımı bekliyor.
5. ⬜ Tempo tahmini (2.3).

---

## 3. Ton geri bildirim döngüsü ("Ton Karşılaştır")

Sorun: Kurulan ton kulağa referanstan belli ki farklı (yeterince "çalgılamıyor", bir efekt eksik), ama farkı kelimeyle anlatmak zor.
Hedef: Referans gitar sesi ile benim tonumu ses dosyası olarak verip neyin eksik olduğunu ölçmek ve tonu ona göre güncellemek.

### Girdiler
- **Referans**: Stem Splitter'dan çıkan gitar stemi, aynı bölüm (ör. ana riff, 10–20 sn).
- **Benimki**: Aynı bölümü benim tonumla çalmış hâlim. Daha iyisi: bölümü bir kez **DI** (temiz, efektsiz) kaydetmek. DI varsa ton değiştikçe yeniden çalmaya gerek kalmaz.
- **Sözlü not** (isteğe bağlı): "daha boğuk olmalı", "palm mute'lar daha çok vurmalı" gibi.

### Ölçülecekler ve tona karşılığı

| Ölçüm | Ne söyler | Tondaki karşılığı |
|---|---|---|
| Uzun dönem ortalama spektrum (1/3 oktav bantlar), iki ses arasındaki fark eğrisi | Hangi frekans aralığı eksik/fazla | Channel EQ / Gojira'nın 9 bant EQ'su, Bass/Mid/Treble/Presence |
| Alt bölge (<120 Hz) enerjisi ve sönümü | Palm mute'ların "göğse vurması", çamurluk | High-pass, Gojira low, compressor |
| 2–5 kHz ve 6–10 kHz oranı | Netlik vs. fizz | Presence, low-pass, cab/mic |
| Spektral düzlük, harmonik yoğunluk | Distortion miktarı (gain) | Gain, overdrive pedalı |
| Crest factor, zarf (attack/sustain) | Ne kadar sıkıştırılmış | Compressor, gain |
| Gürültü tabanı, notalar arası sessizlik | Gate davranışı | Noise Gate |
| Stereo genişlik, iki kanal arası korelasyon | Double tracking (çoğu metal kayıtta iki ayrı gitar sol/sağ) | Ton değil, kayıt: iki take ya da doubler |
| Modülasyon, yankı kuyruğu | Delay/reverb/chorus var mı | Post FX |

Ölçümler Claude'a sayısal bir rapor olarak gider ("referans 2–4 kHz'de +5 dB, alt bölge daha kısa sönümlü, daha sıkıştırılmış") ve Claude `build_tone` ile tonu günceller. Sözlü not raporla birlikte değerlendirilir.

### Sınırlar
- Referans, mastering'den geçmiş ve çoğu zaman üst üste binmiş birden çok gitar. Stem ayrımında başka enstrüman sızıntısı olur. Birebir aynı ses hedeflenmez, "aynı karakter" hedeflenir.
- Gitar, manyetik ve çalış farkı tonla düzeltilemez. Rapor bunları ayrıca söylemeli (ör. "attack farkı çalıştan").
- Karşılaştırma aynı bölümde ve zamanda hizalanmış olmalı (cross-correlation ile otomatik hizalama).

### Aşamalar
1. ✅ **v0, elle**: İki ses dosyası → `logic-mcp/analysis/compare_tone.py` (`numpy`, `matplotlib`; ses ffmpeg ile okunur) rapor + fark grafiği üretir → Claude tonu günceller → kullanıcı yeniden dinler. (2026-12-04)
2. ✅ **v1, logic-mcp aracı**: `compare_tone(reference, mine, ref_start?, mine_start?, duration?)`. Gitar Tonu sohbetine dosya sürükle-bırak; kısa take referansın içinde otomatik bulunur. Talimatlar `logic-mcp/CLAUDE.md`'de. Gerçek kayıtla deneme bekliyor.
3. ⬜ **v2, Logic'siz reamp**: Spotify'ın `pedalboard` kütüphanesi Audio Unit pluginleri Python içinde yükleyebiliyor: DI kaydı Gojira X'ten offline geçirilir. Böylece döngü kullanıcı çalmadan döner: ayar → render → ölç → ayar. Logic'in kendi pluginleri (Channel EQ vb.) Logic dışında açılamaz, onların yerine pedalboard'un EQ/kompresörüyle yaklaşık render alınır, sonuç `.cst`'ye yazılır.
4. ⬜ **v3, otomatik eşleştirme**: Gojira X parametreleri üzerinde küçük bir arama/optimizasyon (fark skorunu düşürecek şekilde), Claude başlangıç noktasını ve sınırları belirler. Sonunda A/B dinleme.

---

## 4. Ortak uygulama

Şu an üç ayrı arayüz var: Riffstreak (Tauri), Gitar Tonu (tarayıcıda `:4848`), gojira-tone-builder (ayrı web uygulaması).
Hedef: tek uygulama, sekmeler hâlinde.

```
Riffstreak
├─ Kütüphane      parçalar (song.json): kaynak, stemler, tonlar, take'ler
├─ Parça Hazırla  bölüm 2
├─ Ton            Gitar Tonu sohbeti, gitarlar ve akortlar
├─ Tonlar         kayıtlı tonlar ve her birinin gitar ayarı (Gitar Tonu'nda var)
├─ Ton Karşılaştır bölüm 3
├─ Pratik         mevcut nota takibi ve take kaydı
└─ Geçmiş / Ayarlar
```

### Mimari önerisi
- Kabuk: **Riffstreak masaüstü uygulaması** (Tauri + React). En olgun arayüz o, tasarım sistemi (`docs/design/DESIGN_SYSTEM.md`) hazır.
- `logic-mcp` Node sunucusu Tauri **sidecar** olarak uygulamayla birlikte başlar. React sekmeleri onun HTTP API'sini çağırır. MCP sunucusu olarak Claude Code'dan da kullanılmaya devam eder.
- Python işleri (ton analizi, pedalboard) `apps/api-ml`'e ya da ayrı bir yerel Python sidecar'a gider.
- Ortak veri modeli **Song**: Riffstreak kütüphanesindeki parça; kaynak sesi, stemleri, tonları ve take'leri aynı kayıtta. Parça Hazırla'nın ürettiği `backing.wav` doğrudan Pratik'e gider.

### Adımlar
1. ⬜ Emirhan'la mimariyi konuşmak (kabuk, sidecar, Song modeli).
2. ⬜ `logic-mcp` HTTP API'sini belgelemek, arayüz kodundan ayırmak.
3. 🟡 Riffstreak'e "Ton" sekmesi: ✅ şimdilik iframe ile gömülü (Guitar Tone sayfası). ⬜ Arayüzü React'e ve tasarım sistemine taşımak.
4. 🟡 `logic-mcp`'yi uygulama içinden başlatmak: ✅ RiffStreak açılınca `launch.json`'daki Node ile başlatıyor (2026-12-04). ⬜ Node'u ve kodu uygulamayla birlikte paketlemek (sidecar), böylece repo ve Node kurulu olmadan da çalışsın.
5. ⬜ Parça Hazırla ve Ton Karşılaştır sekmeleri (bölüm 2 ve 3 hazır oldukça).
6. ⬜ Gitar Tonu'nun ayrı `.app`'ini ve `gojira-tone-builder`'ı emekliye ayırmak ya da birleştirmek.

---

## 5. Önerilen sıra

1. ✅ Toparlama (bölüm 1).
2. ✅ Parça Hazırla v0: `prepare_song` (indirme + klasör). Stem ayırma Logic'te.
3. ✅ Ton Karşılaştır v0–v1: analiz betiği + rapor + `compare_tone`. Gerçek kayıtla denenecek.
4. Logic şablonu + AppleScript ile projeyi otomatik açma.
5. Ortak uygulamaya geçiş (Emirhan'la birlikte).
6. Ton Karşılaştır v2–v3 (offline reamp, otomatik eşleştirme).

## Açık sorular
- ~~Stem ayırma için Stem Splitter mı Demucs mu?~~ Karar: sadece Logic'in Stem Splitter'ı (2026-12-04).
- DI kaydını nasıl alacağız: Logic'te ayrı bir kanal mı, Riffstreak'in kaydedicisi mi?
- `gojira-tone-builder`: birleşecek mi, kalacak mı?
- Ortak uygulamada Claude Code bağımlılığı: herkesin makinesinde Claude Code giriş yapılmış mı olacak, yoksa API anahtarı mı?
