import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Notes go to a throwaway data folder, never the user's.
process.env.LOGIC_MCP_DATA_DIR = mkdtempSync(join(tmpdir(), "logic-mcp-data-"));
const { extractSettings, getNotes, saveNotes, replaceSettings, shareReplies } = await import("../tones.js");
const { scoreCandidate } = await import("../songs.js");

test("guitar settings from the usual reply forms", () => {
  assert.deepEqual(extractSettings("Ton hazır.\n\n**Gitar ayarı:** Manyetik: köprü · Volume 10 · Tone 6–7. Palm-mute'ları sıkı tut.\n\nKaynaklar:\n- x"), {
    pickup: "köprü",
    volume: "10",
    tone: "6–7",
    tips: "Palm-mute'ları sıkı tut.",
  });
  const bold = extractSettings("**Gitar ayarı:** Manyetik: **iki manyetik birlikte (orta konum)** · Volume **6-7** · Tone **6**\n\nVolume'u biraz geri al.");
  assert.equal(bold?.pickup, "iki manyetik birlikte (orta konum)");
  assert.equal(bold?.volume, "6-7");
  assert.equal(bold?.tone, "6");
  const prose = extractSettings("**Gitar ayarı:** Manyetik köprüde, Volume 9, Tone 6. Cızırtı tizde.");
  assert.equal(prose?.pickup, "köprüde");
  assert.equal(prose?.volume, "9");
  assert.equal(prose?.tips, "Cızırtı tizde.");
  assert.equal(extractSettings("Ton hazır, iyi çalışmalar."), undefined);
});

test("a reply for two tones gives each its own line", () => {
  const reply = "### Gitar ayarı\n- **Gitar 1 (melodi):** Manyetik: **ikisi birden** · Volume **7** · Tone **8**. Arpejleri hafif çal.\n- **Gitar 2 (fuzz):** Manyetik: **köprü** · Volume **10** · Tone **6**. Akorları açık bırak.";
  const one = extractSettings(reply, "You Said - Fontaines D.C. - Gitar 1 - Chorus'lu Temiz Melodi.cst");
  const two = extractSettings(reply, "You Said - Fontaines D.C. - Gitar 2 - Fuzz Duvarı ve Ritimler.cst");
  assert.deepEqual([one?.pickup, one?.volume, one?.tone, one?.tips], ["ikisi birden", "7", "8", "Arpejleri hafif çal."]);
  assert.deepEqual([two?.pickup, two?.volume, two?.tone, two?.tips], ["köprü", "10", "6", "Akorları açık bırak."]);
  const turn = [{ texts: [] as string[] }, { texts: ["cevap"] }];
  shareReplies(turn);
  assert.deepEqual(turn[0].texts, ["cevap"]);
});

test("notes are merged, a manual edit replaces settings", () => {
  saveNotes("/x/Song - Artist - Solo.cst", { song: "Song", settings: { pickup: "köprü", volume: "10" }, source: "build_tone" });
  saveNotes("Song - Artist - Solo", { reply: "metin", settings: { tone: "7" } });
  const n = getNotes("Song - Artist - Solo.cst")!;
  assert.deepEqual(n.settings, { pickup: "köprü", volume: "10", tone: "7" });
  assert.equal(n.reply, "metin");
  assert.equal(n.song, "Song");
  replaceSettings("Song - Artist - Solo.cst", { pickup: "sap" });
  assert.deepEqual(getNotes("Song - Artist - Solo.cst")!.settings, { pickup: "sap" });
});

test("song search prefers the studio recording", () => {
  const s = (title: string, channel: string, duration = 200) => scoreCandidate({ id: "", url: "", title, channel, duration }, "Knocked Loose", "Counting Worms");
  const topic = s("Counting Worms", "Knocked Loose - Topic");
  assert.ok(topic > s("Knocked Loose - Counting Worms (Guitar Cover)", "someone"));
  assert.ok(topic > s("Knocked Loose - Counting Worms LIVE at Furnace Fest", "fan"));
  assert.ok(s("Knocked Loose - Counting Worms (Official Audio)", "Pure Noise Records") > s("Knocked Loose - Counting Worms", "random"));
});
