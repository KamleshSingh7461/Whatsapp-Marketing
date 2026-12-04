-- CreateTable
CREATE TABLE "GoogleSheetsBackupConfig" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "credentialsEnc" TEXT,
    "serviceAccountEmail" TEXT,
    "spreadsheetId" TEXT,
    "spreadsheetUrl" TEXT,
    "spreadsheetTitle" TEXT NOT NULL DEFAULT 'FGSN WhatsApp Contacts Backup',
    "sheetTabName" TEXT NOT NULL DEFAULT 'Contacts',
    "includeLeadsTab" BOOLEAN NOT NULL DEFAULT true,
    "shareWithEmail" TEXT,
    "driveFolderId" TEXT,
    "syncTime" TEXT NOT NULL DEFAULT '02:00',
    "syncTimezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncStatus" TEXT,
    "lastSyncMessage" TEXT,
    "lastSyncedContacts" INTEGER NOT NULL DEFAULT 0,
    "lastSyncedLeads" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleSheetsBackupConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleSheetsBackupLog" (
    "id" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "contactsCount" INTEGER NOT NULL DEFAULT 0,
    "leadsCount" INTEGER NOT NULL DEFAULT 0,
    "spreadsheetId" TEXT,
    "message" TEXT,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleSheetsBackupLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GoogleSheetsBackupLog_createdAt_idx" ON "GoogleSheetsBackupLog"("createdAt");

-- CreateTable
CREATE TABLE "EmailBackupConfig" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "recipients" TEXT NOT NULL DEFAULT '',
    "includeLeads" BOOLEAN NOT NULL DEFAULT true,
    "syncTime" TEXT NOT NULL DEFAULT '02:00',
    "syncTimezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "useCustomSmtp" BOOLEAN NOT NULL DEFAULT false,
    "smtpHost" TEXT,
    "smtpPort" INTEGER NOT NULL DEFAULT 587,
    "smtpUser" TEXT,
    "smtpPassEnc" TEXT,
    "smtpFrom" TEXT,
    "lastSentAt" TIMESTAMP(3),
    "lastSentStatus" TEXT,
    "lastSentMessage" TEXT,
    "lastSentContacts" INTEGER NOT NULL DEFAULT 0,
    "lastSentLeads" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailBackupConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailBackupLog" (
    "id" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "recipients" TEXT NOT NULL,
    "contactsCount" INTEGER NOT NULL DEFAULT 0,
    "leadsCount" INTEGER NOT NULL DEFAULT 0,
    "attachmentBytes" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailBackupLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailBackupLog_createdAt_idx" ON "EmailBackupLog"("createdAt");
