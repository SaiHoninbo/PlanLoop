-- CreateEnum
CREATE TYPE "SourceProviderV1" AS ENUM ('GITHUB', 'RAILWAY', 'OPENAPI');

-- CreateEnum
CREATE TYPE "SourceInformationClassV1" AS ENUM ('PUBLIC', 'WORKSPACE', 'RESTRICTED');

-- CreateTable
CREATE TABLE "GenericProviderConnection" (
    "id" TEXT NOT NULL,
    "organizationId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "provider" "SourceProviderV1" NOT NULL,
    "externalIdentity" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GenericProviderConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalResourceRef" (
    "id" TEXT NOT NULL,
    "organizationId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "connectionId" TEXT NOT NULL,
    "externalResourceId" TEXT NOT NULL,
    "resourceKind" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "informationClass" "SourceInformationClassV1" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalResourceRef_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RealitySource" (
    "id" TEXT NOT NULL,
    "organizationId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "connectionId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "authorityReference" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RealitySource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceFactCapabilityV1" (
    "id" TEXT NOT NULL,
    "organizationId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "realitySourceId" TEXT NOT NULL,
    "factType" TEXT NOT NULL,
    "informationClass" "SourceInformationClassV1" NOT NULL,
    "allowedPurposes" TEXT[],
    "evidenceClass" TEXT NOT NULL,
    "derivationAllowed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "SourceFactCapabilityV1_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourcePolicy" (
    "id" TEXT NOT NULL,
    "organizationId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "allowedProviders" "SourceProviderV1"[],
    "allowedPurposes" TEXT[],
    "maxObservationAgeMs" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourcePolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceInformationPolicy" (
    "id" TEXT NOT NULL,
    "organizationId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "allowedClasses" "SourceInformationClassV1"[],
    "allowedPurposes" TEXT[],
    "derivationAllowed" BOOLEAN NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourceInformationPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RealitySourceBinding" (
    "id" TEXT NOT NULL,
    "organizationId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "realitySourceId" TEXT NOT NULL,
    "membershipId" UUID NOT NULL,
    "producerIdentity" TEXT NOT NULL,
    "authorityReference" TEXT NOT NULL,
    "authorityRevision" INTEGER NOT NULL,
    "sourcePolicyId" TEXT NOT NULL,
    "sourcePolicyRevision" INTEGER NOT NULL,
    "informationPolicyId" TEXT NOT NULL,
    "informationPolicyRevision" INTEGER NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RealitySourceBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RealityObservation" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "realitySourceId" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "producerIdentity" TEXT NOT NULL,
    "observationId" TEXT NOT NULL,
    "sourceRevision" TEXT NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "policyRevision" INTEGER NOT NULL,
    "informationPolicyRevision" INTEGER NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evidenceId" TEXT NOT NULL,
    "evidenceDigest" TEXT NOT NULL,
    "evidenceSourceRef" TEXT NOT NULL,
    "facts" JSONB NOT NULL,

    CONSTRAINT "RealityObservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GenericProviderConnection_organizationId_workspaceId_provid_idx" ON "GenericProviderConnection"("organizationId", "workspaceId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "GenericProviderConnection_scope_key" ON "GenericProviderConnection"("id", "organizationId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "GenericProviderConnection_identity_key" ON "GenericProviderConnection"("workspaceId", "provider", "externalIdentity");

-- CreateIndex
CREATE INDEX "ExternalResourceRef_organizationId_workspaceId_informationC_idx" ON "ExternalResourceRef"("organizationId", "workspaceId", "informationClass");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalResourceRef_scope_key" ON "ExternalResourceRef"("id", "organizationId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalResourceRef_external_identity_key" ON "ExternalResourceRef"("connectionId", "externalResourceId");

-- CreateIndex
CREATE INDEX "RealitySource_organizationId_workspaceId_connectionId_idx" ON "RealitySource"("organizationId", "workspaceId", "connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "RealitySource_scope_key" ON "RealitySource"("id", "organizationId", "workspaceId");

-- CreateIndex
CREATE INDEX "SourceFactCapabilityV1_organizationId_workspaceId_realitySo_idx" ON "SourceFactCapabilityV1"("organizationId", "workspaceId", "realitySourceId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceFactCapabilityV1_source_key" ON "SourceFactCapabilityV1"("id", "realitySourceId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceFactCapabilityV1_fact_type_key" ON "SourceFactCapabilityV1"("realitySourceId", "factType");

-- CreateIndex
CREATE INDEX "SourcePolicy_organizationId_workspaceId_expiresAt_idx" ON "SourcePolicy"("organizationId", "workspaceId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SourcePolicy_revision_scope_key" ON "SourcePolicy"("id", "revision", "organizationId", "workspaceId");

-- CreateIndex
CREATE INDEX "SourceInformationPolicy_organizationId_workspaceId_expiresA_idx" ON "SourceInformationPolicy"("organizationId", "workspaceId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SourceInformationPolicy_revision_scope_key" ON "SourceInformationPolicy"("id", "revision", "organizationId", "workspaceId");

-- CreateIndex
CREATE INDEX "RealitySourceBinding_workspaceId_membershipId_revokedAt_idx" ON "RealitySourceBinding"("workspaceId", "membershipId", "revokedAt");

-- CreateIndex
CREATE INDEX "RealitySourceBinding_organizationId_workspaceId_realitySour_idx" ON "RealitySourceBinding"("organizationId", "workspaceId", "realitySourceId");

-- CreateIndex
CREATE UNIQUE INDEX "RealitySourceBinding_scope_key" ON "RealitySourceBinding"("id", "organizationId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "RealitySourceBinding_producer_scope_key" ON "RealitySourceBinding"("organizationId", "workspaceId", "realitySourceId", "membershipId", "producerIdentity", "authorityRevision");

-- CreateIndex
CREATE INDEX "RealityObservation_organizationId_workspaceId_realitySource_idx" ON "RealityObservation"("organizationId", "workspaceId", "realitySourceId", "acceptedAt");

-- CreateIndex
CREATE INDEX "RealityObservation_organizationId_workspaceId_bindingId_acc_idx" ON "RealityObservation"("organizationId", "workspaceId", "bindingId", "acceptedAt");

-- CreateIndex
CREATE INDEX "RealityObservation_contentDigest_idx" ON "RealityObservation"("contentDigest");

-- CreateIndex
CREATE UNIQUE INDEX "RealityObservation_identity_key" ON "RealityObservation"("organizationId", "workspaceId", "bindingId", "producerIdentity", "observationId");

-- AddForeignKey
ALTER TABLE "GenericProviderConnection" ADD CONSTRAINT "GenericProviderConnection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GenericProviderConnection" ADD CONSTRAINT "GenericProviderConnection_workspaceId_organizationId_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalResourceRef" ADD CONSTRAINT "ExternalResourceRef_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalResourceRef" ADD CONSTRAINT "ExternalResourceRef_workspaceId_organizationId_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalResourceRef" ADD CONSTRAINT "ExternalResourceRef_connectionId_organizationId_workspaceI_fkey" FOREIGN KEY ("connectionId", "organizationId", "workspaceId") REFERENCES "GenericProviderConnection"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySource" ADD CONSTRAINT "RealitySource_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySource" ADD CONSTRAINT "RealitySource_workspaceId_organizationId_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySource" ADD CONSTRAINT "RealitySource_connectionId_organizationId_workspaceId_fkey" FOREIGN KEY ("connectionId", "organizationId", "workspaceId") REFERENCES "GenericProviderConnection"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySource" ADD CONSTRAINT "RealitySource_resourceId_organizationId_workspaceId_fkey" FOREIGN KEY ("resourceId", "organizationId", "workspaceId") REFERENCES "ExternalResourceRef"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceFactCapabilityV1" ADD CONSTRAINT "SourceFactCapabilityV1_realitySourceId_organizationId_work_fkey" FOREIGN KEY ("realitySourceId", "organizationId", "workspaceId") REFERENCES "RealitySource"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcePolicy" ADD CONSTRAINT "SourcePolicy_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcePolicy" ADD CONSTRAINT "SourcePolicy_workspaceId_organizationId_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceInformationPolicy" ADD CONSTRAINT "SourceInformationPolicy_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceInformationPolicy" ADD CONSTRAINT "SourceInformationPolicy_workspaceId_organizationId_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySourceBinding" ADD CONSTRAINT "RealitySourceBinding_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySourceBinding" ADD CONSTRAINT "RealitySourceBinding_workspaceId_organizationId_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySourceBinding" ADD CONSTRAINT "RealitySourceBinding_membershipId_workspaceId_fkey" FOREIGN KEY ("membershipId", "workspaceId") REFERENCES "Membership"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySourceBinding" ADD CONSTRAINT "RealitySourceBinding_realitySourceId_organizationId_worksp_fkey" FOREIGN KEY ("realitySourceId", "organizationId", "workspaceId") REFERENCES "RealitySource"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySourceBinding" ADD CONSTRAINT "RealitySourceBinding_sourcePolicyId_sourcePolicyRevision_o_fkey" FOREIGN KEY ("sourcePolicyId", "sourcePolicyRevision", "organizationId", "workspaceId") REFERENCES "SourcePolicy"("id", "revision", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealitySourceBinding" ADD CONSTRAINT "RealitySourceBinding_informationPolicyId_informationPolicy_fkey" FOREIGN KEY ("informationPolicyId", "informationPolicyRevision", "organizationId", "workspaceId") REFERENCES "SourceInformationPolicy"("id", "revision", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealityObservation" ADD CONSTRAINT "RealityObservation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealityObservation" ADD CONSTRAINT "RealityObservation_workspaceId_organizationId_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealityObservation" ADD CONSTRAINT "RealityObservation_realitySourceId_organizationId_workspac_fkey" FOREIGN KEY ("realitySourceId", "organizationId", "workspaceId") REFERENCES "RealitySource"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RealityObservation" ADD CONSTRAINT "RealityObservation_bindingId_organizationId_workspaceId_fkey" FOREIGN KEY ("bindingId", "organizationId", "workspaceId") REFERENCES "RealitySourceBinding"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Reality observations are accepted history, never mutable current state.
CREATE FUNCTION "planloop_prevent_reality_observation_mutation"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'RealityObservation is append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "RealityObservation_append_only_update_delete"
BEFORE UPDATE OR DELETE ON "RealityObservation"
FOR EACH ROW EXECUTE FUNCTION "planloop_prevent_reality_observation_mutation"();

CREATE TRIGGER "RealityObservation_append_only_truncate"
BEFORE TRUNCATE ON "RealityObservation"
FOR EACH STATEMENT EXECUTE FUNCTION "planloop_prevent_reality_observation_mutation"();
