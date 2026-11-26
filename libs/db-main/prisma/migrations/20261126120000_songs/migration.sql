-- CreateTable
CREATE TABLE "Song" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "artist" TEXT,
    "format" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "fileData" BYTEA NOT NULL,
    "summary" JSONB NOT NULL,
    "settings" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Song_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SongAttempt" (
    "id" TEXT NOT NULL,
    "songId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "trackIndex" INTEGER NOT NULL,
    "speed" DOUBLE PRECISION NOT NULL,
    "barStart" INTEGER,
    "barEnd" INTEGER,
    "durationMs" INTEGER NOT NULL,
    "accuracyPct" DOUBLE PRECISION NOT NULL,
    "pitchAccuracyPct" DOUBLE PRECISION NOT NULL,
    "timingAccuracyPct" DOUBLE PRECISION NOT NULL,
    "totalNotes" INTEGER NOT NULL,
    "report" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SongAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Song_fileHash_key" ON "Song"("fileHash");

-- CreateIndex
CREATE INDEX "Song_createdAt_idx" ON "Song"("createdAt");

-- CreateIndex
CREATE INDEX "SongAttempt_songId_createdAt_idx" ON "SongAttempt"("songId", "createdAt");

-- CreateIndex
CREATE INDEX "SongAttempt_createdAt_idx" ON "SongAttempt"("createdAt");

-- AddForeignKey
ALTER TABLE "SongAttempt" ADD CONSTRAINT "SongAttempt_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;
