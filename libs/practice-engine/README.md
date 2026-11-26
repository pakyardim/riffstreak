# practice-engine

Pure TypeScript engine behind RiffStreak's song practice mode: song import (MIDI / Guitar Pro / MusicXML),
reference timeline, real-time pitch & onset detection, alignment (real-time and free mode) and scoring.

No React, no DOM rendering. Runs in the browser main thread, in Web Workers and in Node (tests).

See `docs/song-practice/ARCHITECTURE.md` for the design.

Run tests: `pnpm nx test practice-engine`
