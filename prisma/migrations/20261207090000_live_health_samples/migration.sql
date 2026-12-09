-- How lives' video and sound got through, measured by the apps (docs/features/live-health.md).
-- CreateEnum
CREATE TYPE "LiveHealthRole" AS ENUM ('HOST', 'GUEST', 'VIEWER');

-- CreateTable
CREATE TABLE "live_health_samples" (
    "id" UUID NOT NULL,
    "streamId" TEXT NOT NULL,
    "userId" TEXT,
    "role" "LiveHealthRole" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "seconds" INTEGER NOT NULL,
    "platform" TEXT,
    "appVersion" TEXT,
    "deviceModel" TEXT,
    "network" TEXT,
    "quality" TEXT,
    "protocol" TEXT,
    "candidate" TEXT,
    "rttMs" INTEGER,
    "reconnects" INTEGER NOT NULL DEFAULT 0,
    "sendKbps" INTEGER,
    "sendAudioKbps" INTEGER,
    "sendWidth" INTEGER,
    "sendHeight" INTEGER,
    "sendFps" DOUBLE PRECISION,
    "limitBandwidthPct" INTEGER,
    "limitCpuPct" INTEGER,
    "sendLossPct" DOUBLE PRECISION,
    "sendRttMs" INTEGER,
    "availableOutKbps" INTEGER,
    "encoder" TEXT,
    "sendLayers" JSONB,
    "recvKbps" INTEGER,
    "recvWidth" INTEGER,
    "recvHeight" INTEGER,
    "recvFps" DOUBLE PRECISION,
    "recvLossPct" DOUBLE PRECISION,
    "jitterMs" INTEGER,
    "freezes" INTEGER,
    "freezeMs" INTEGER,
    "pausedMs" INTEGER,
    "framesDropped" INTEGER,
    "delayMs" INTEGER,
    "decoder" TEXT,
    "audioKbps" INTEGER,
    "audioLossPct" DOUBLE PRECISION,
    "audioConcealedPct" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_health_samples_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "live_health_samples_streamId_at_idx" ON "live_health_samples"("streamId", "at");

-- CreateIndex
CREATE INDEX "live_health_samples_at_idx" ON "live_health_samples"("at");

-- AddForeignKey
ALTER TABLE "live_health_samples" ADD CONSTRAINT "live_health_samples_streamId_fkey" FOREIGN KEY ("streamId") REFERENCES "streams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_health_samples" ADD CONSTRAINT "live_health_samples_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

