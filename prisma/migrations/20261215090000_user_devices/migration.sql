-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'NEW_SIGN_IN';

-- AlterTable
ALTER TABLE "user_sessions" ADD COLUMN     "deviceName" TEXT;

