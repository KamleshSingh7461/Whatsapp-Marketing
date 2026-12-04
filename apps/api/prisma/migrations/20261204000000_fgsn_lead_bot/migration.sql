-- CreateEnum
CREATE TYPE "EnquiryCategory" AS ENUM ('BROADCASTING', 'COURSES', 'GENERAL');

-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'ASSIGNED', 'CONTACTED', 'IN_DISCUSSION', 'FOLLOW_UP_REQUIRED', 'CONVERTED', 'CLOSED_NOT_INTERESTED', 'UNRESPONSIVE');

-- AlterTable
ALTER TABLE "User" ADD COLUMN "department" TEXT;

-- AlterTable
ALTER TABLE "Conversation"
ADD COLUMN "botState" TEXT NOT NULL DEFAULT 'IDLE',
ADD COLUMN "botCategory" TEXT,
ADD COLUMN "botDataJson" JSONB,
ADD COLUMN "botPaused" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "humanHandover" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "handoverDepartment" TEXT,
ADD COLUMN "handoverRequestedAt" TIMESTAMP(3),
ADD COLUMN "lastCustomerMsgAt" TIMESTAMP(3),
ADD COLUMN "lastBotMsgAt" TIMESTAMP(3),
ADD COLUMN "activeLeadId" TEXT;

-- CreateTable
CREATE TABLE "LeadSequence" (
    "prefix" TEXT NOT NULL,
    "lastValue" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LeadSequence_pkey" PRIMARY KEY ("prefix")
);

-- CreateTable
CREATE TABLE "WhatsappAutomationConfig" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "botEnabled" BOOLEAN NOT NULL DEFAULT true,
    "courseUrl" TEXT NOT NULL DEFAULT '',
    "masterClassUrl" TEXT NOT NULL DEFAULT '',
    "broadcastingDept" TEXT NOT NULL DEFAULT 'Broadcasting Team',
    "coursesDept" TEXT NOT NULL DEFAULT 'FGSN Learn Team',
    "generalDept" TEXT NOT NULL DEFAULT 'General Support',
    "supportTimezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "supportStartTime" TEXT NOT NULL DEFAULT '10:00',
    "supportEndTime" TEXT NOT NULL DEFAULT '18:00',
    "supportWorkingDays" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5, 6]::INTEGER[],
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsappAutomationConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsappLead" (
    "id" TEXT NOT NULL,
    "leadCode" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "customerName" TEXT,
    "email" TEXT,
    "organization" TEXT,
    "designation" TEXT,
    "occupation" TEXT,
    "preferredPhone" TEXT,
    "category" "EnquiryCategory" NOT NULL,
    "department" TEXT NOT NULL,
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "humanHandover" BOOLEAN NOT NULL DEFAULT false,
    "outsideSupportHours" BOOLEAN NOT NULL DEFAULT false,
    "eventType" TEXT,
    "eventName" TEXT,
    "location" TEXT,
    "eventDate" TEXT,
    "eventDays" TEXT,
    "audienceSize" TEXT,
    "servicesRequired" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "courseInterest" TEXT,
    "courseAssistance" TEXT,
    "areaOfInterest" TEXT,
    "queryText" TEXT,
    "rawDetailsJson" JSONB,
    "assignedToId" TEXT,
    "assignedToName" TEXT,
    "assignedAt" TIMESTAMP(3),
    "followUpAt" TIMESTAMP(3),
    "internalNotes" TEXT,
    "firstResponseAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'whatsapp',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsappLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsappLeadHistory" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "fromStatus" "LeadStatus",
    "toStatus" "LeadStatus",
    "assignedToName" TEXT,
    "note" TEXT,
    "byUserId" TEXT,
    "byName" TEXT NOT NULL,
    "byRole" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsappLeadHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsappAutomationLog" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT,
    "phone" TEXT,
    "eventType" TEXT NOT NULL,
    "stateBefore" TEXT,
    "stateAfter" TEXT,
    "metaMessageId" TEXT,
    "detailsJson" JSONB,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsappAutomationLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsappLead_leadCode_key" ON "WhatsappLead"("leadCode");

-- CreateIndex
CREATE INDEX "WhatsappLead_category_status_idx" ON "WhatsappLead"("category", "status");

-- CreateIndex
CREATE INDEX "WhatsappLead_status_createdAt_idx" ON "WhatsappLead"("status", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsappLead_assignedToId_idx" ON "WhatsappLead"("assignedToId");

-- CreateIndex
CREATE INDEX "WhatsappLead_contactId_idx" ON "WhatsappLead"("contactId");

-- CreateIndex
CREATE INDEX "WhatsappLead_conversationId_idx" ON "WhatsappLead"("conversationId");

-- CreateIndex
CREATE INDEX "WhatsappLead_followUpAt_idx" ON "WhatsappLead"("followUpAt");

-- CreateIndex
CREATE INDEX "WhatsappLeadHistory_leadId_createdAt_idx" ON "WhatsappLeadHistory"("leadId", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsappAutomationLog_createdAt_idx" ON "WhatsappAutomationLog"("createdAt");

-- CreateIndex
CREATE INDEX "WhatsappAutomationLog_phone_idx" ON "WhatsappAutomationLog"("phone");

-- AddForeignKey
ALTER TABLE "WhatsappLead" ADD CONSTRAINT "WhatsappLead_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappLead" ADD CONSTRAINT "WhatsappLead_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsappLeadHistory" ADD CONSTRAINT "WhatsappLeadHistory_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "WhatsappLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
