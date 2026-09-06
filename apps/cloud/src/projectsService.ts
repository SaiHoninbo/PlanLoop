import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Db;

export const PROJECT_NAME_MAX_LENGTH = 120;
export const PROJECT_CARD_TITLE_MAX_LENGTH = 120;
export const PROJECT_CARD_BATCH_MAX_SIZE = 100;
export const PROJECT_LIST_MAX_SIZE = 100;
export const PROJECT_LIST_DEFAULT_SIZE = 50;

const PROJECT_ADMIN_ROLES = new Set(["workspace_owner", "workspace_admin"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ProjectScopeInput {
  organizationId: string;
  workspaceId: string;
  actorUserId: string;
}

export interface CreateProjectInput extends ProjectScopeInput {
  name: string;
}

export interface ListProjectsInput {
  organizationId: string;
  workspaceId: string;
  actorUserId: string;
  limit?: number;
}

export interface CreateProjectCardInput extends ProjectScopeInput {
  projectId: string;
  title: string;
}

export interface ListProjectCardsInput {
  organizationId: string;
  workspaceId: string;
  actorUserId: string;
  projectId: string;
  limit?: number;
}

export interface BatchDeleteProjectCardsInput extends ProjectScopeInput {
  projectId: string;
  cardIds: readonly string[];
}

export interface ProjectReadback {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectCardReadback {
  id: string;
  organizationId: string;
  workspaceId: string;
  projectId: string;
  title: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface BatchDeleteProjectCardsReadback {
  projectId: string;
  workspaceId: string;
  deletedCount: number;
  cardIds: string[];
}

function invalid(code: string, message: string): never {
  throw new CloudDomainError(code, message, 400);
}

function requiredBoundedText(value: unknown, field: string, maxLength: number, code: string): string {
  if (typeof value !== "string") invalid(code, `${field} must be a string`);
  const normalized = (value as string).trim();
  if (!normalized || normalized.length > maxLength) invalid(code, `${field} must contain 1-${maxLength} characters`);
  return normalized;
}

export function normalizeProjectName(value: unknown): string {
  return requiredBoundedText(value, "name", PROJECT_NAME_MAX_LENGTH, "INVALID_PROJECT_NAME");
}

export function normalizeProjectCardTitle(value: unknown): string {
  return requiredBoundedText(value, "title", PROJECT_CARD_TITLE_MAX_LENGTH, "INVALID_PROJECT_CARD_TITLE");
}

function assertUuid(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) invalid("INVALID_PROJECT_REQUEST", `${field} must be a UUID`);
}

function assertCardIds(cardIds: readonly string[]): string[] {
  if (!Array.isArray(cardIds) || cardIds.length === 0 || cardIds.length > PROJECT_CARD_BATCH_MAX_SIZE) {
    invalid("INVALID_PROJECT_CARD_BATCH", `cardIds must contain 1-${PROJECT_CARD_BATCH_MAX_SIZE} items`);
  }
  const normalized = [...cardIds];
  normalized.forEach((id, index) => assertUuid(id, `cardIds[${index}]`));
  if (new Set(normalized).size !== normalized.length) invalid("INVALID_PROJECT_CARD_BATCH", "cardIds must not contain duplicates");
  return normalized;
}

function projectListLimit(value: unknown): number {
  if (value === undefined) return PROJECT_LIST_DEFAULT_SIZE;
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > PROJECT_LIST_MAX_SIZE) {
    invalid("INVALID_PROJECT_LIST_LIMIT", `limit must contain 1-${PROJECT_LIST_MAX_SIZE}`);
  }
  return value as number;
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function projectReadback(project: any): ProjectReadback {
  return {
    id: project.id,
    organizationId: project.organizationId,
    workspaceId: project.workspaceId,
    name: project.name,
    createdByUserId: project.createdByUserId,
    createdAt: iso(project.createdAt),
    updatedAt: iso(project.updatedAt),
  };
}

function cardReadback(card: any): ProjectCardReadback {
  return {
    id: card.id,
    organizationId: card.organizationId,
    workspaceId: card.workspaceId,
    projectId: card.projectId,
    title: card.title,
    createdByUserId: card.createdByUserId,
    createdAt: iso(card.createdAt),
    updatedAt: iso(card.updatedAt),
    deletedAt: card.deletedAt ? iso(card.deletedAt) : null,
  };
}

async function assertActiveScope(tx: Tx, organizationId: string, workspaceId: string): Promise<void> {
  const organization = await tx.organization.findUnique({ where: { id: organizationId }, select: { id: true, active: true } });
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, organizationId: true, active: true } });
  if (!organization?.active || workspace?.organizationId !== organizationId || !workspace.active) {
    throw new CloudDomainError("WORKSPACE_AUTHORITY_INVALID", "organization and workspace authority must be active", 403);
  }
}

async function activeMembership(tx: Tx, actorUserId: string, workspaceId: string): Promise<any> {
  const membership = await tx.membership.findFirst({
    where: { userId: actorUserId, workspaceId, status: "ACTIVE" },
    select: { id: true, userId: true, workspaceId: true, role: true, status: true },
  });
  if (!membership) throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);
  return membership;
}

async function assertReadAccess(tx: Tx, input: ProjectScopeInput): Promise<any> {
  assertUuid(input.organizationId, "organizationId");
  assertUuid(input.workspaceId, "workspaceId");
  assertUuid(input.actorUserId, "actorUserId");
  await assertActiveScope(tx, input.organizationId, input.workspaceId);
  return activeMembership(tx, input.actorUserId, input.workspaceId);
}

async function assertProjectAdmin(tx: Tx, input: ProjectScopeInput): Promise<any> {
  const membership = await assertReadAccess(tx, input);
  if (!PROJECT_ADMIN_ROLES.has(membership.role)) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace owner or administrator is required", 403);
  }
  return membership;
}

async function scopedProject(tx: Tx, projectId: string, organizationId: string, workspaceId: string): Promise<any> {
  assertUuid(projectId, "projectId");
  const project = await tx.project.findFirst({ where: { id: projectId, organizationId, workspaceId } });
  if (!project) throw new CloudDomainError("PROJECT_NOT_FOUND", "project was not found in the requested workspace", 404);
  return project;
}

export async function createProject(prisma: PrismaClient, input: CreateProjectInput): Promise<ProjectReadback> {
  const name = normalizeProjectName(input.name);
  return (prisma as any).$transaction(async (tx: Tx) => {
    await assertProjectAdmin(tx, input);
    const project = await tx.project.create({
      data: { id: randomUUID(), organizationId: input.organizationId, workspaceId: input.workspaceId, name, createdByUserId: input.actorUserId },
    });
    await tx.auditEvent.create({
      data: {
        id: randomUUID(),
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        action: "PROJECT_CREATED",
        resourceType: "PROJECT",
        resourceId: project.id,
        metadata: { workspaceId: input.workspaceId },
      },
    });
    return projectReadback(project);
  });
}

export async function listProjects(prisma: PrismaClient, input: ListProjectsInput): Promise<ProjectReadback[]> {
  const limit = projectListLimit(input.limit);
  return (prisma as any).$transaction(async (tx: Tx) => {
    await assertReadAccess(tx, input);
    const projects = await tx.project.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: limit });
    return projects.map(projectReadback);
  });
}

export async function createProjectCard(prisma: PrismaClient, input: CreateProjectCardInput): Promise<ProjectCardReadback> {
  const title = normalizeProjectCardTitle(input.title);
  return (prisma as any).$transaction(async (tx: Tx) => {
    await assertReadAccess(tx, input);
    const project = await scopedProject(tx, input.projectId, input.organizationId, input.workspaceId);
    const card = await tx.projectCard.create({
      data: { id: randomUUID(), organizationId: input.organizationId, workspaceId: input.workspaceId, projectId: project.id, title, createdByUserId: input.actorUserId },
    });
    await tx.auditEvent.create({
      data: {
        id: randomUUID(),
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        action: "PROJECT_CARD_CREATED",
        resourceType: "PROJECT_CARD",
        resourceId: card.id,
        metadata: { workspaceId: input.workspaceId, projectId: project.id },
      },
    });
    return cardReadback(card);
  });
}

export async function listProjectCards(prisma: PrismaClient, input: ListProjectCardsInput): Promise<ProjectCardReadback[]> {
  const limit = projectListLimit(input.limit);
  return (prisma as any).$transaction(async (tx: Tx) => {
    await assertReadAccess(tx, input);
    const project = await scopedProject(tx, input.projectId, input.organizationId, input.workspaceId);
    const cards = await tx.projectCard.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId, projectId: project.id, deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: limit });
    return cards.map(cardReadback);
  });
}

export async function batchDeleteProjectCards(prisma: PrismaClient, input: BatchDeleteProjectCardsInput): Promise<BatchDeleteProjectCardsReadback> {
  const cardIds = assertCardIds(input.cardIds);
  return (prisma as any).$transaction(async (tx: Tx) => {
    const membership = await assertReadAccess(tx, input);
    const project = await scopedProject(tx, input.projectId, input.organizationId, input.workspaceId);
    const cards = await tx.projectCard.findMany({ where: { id: { in: cardIds }, organizationId: input.organizationId, workspaceId: input.workspaceId, projectId: project.id, deletedAt: null }, select: { id: true, createdByUserId: true } });
    if (cards.length !== cardIds.length) throw new CloudDomainError("PROJECT_CARD_NOT_FOUND", "one or more cards were not found in the requested project", 404);
    if (!PROJECT_ADMIN_ROLES.has(membership.role) && cards.some((card: any) => card.createdByUserId !== input.actorUserId)) {
      throw new CloudDomainError("PROJECT_CARD_DELETE_FORBIDDEN", "a member may delete only cards they created", 403);
    }
    const updated = await tx.projectCard.updateMany({ where: { id: { in: cardIds }, organizationId: input.organizationId, workspaceId: input.workspaceId, projectId: project.id, deletedAt: null }, data: { deletedAt: new Date() } });
    if (updated.count !== cardIds.length) throw new CloudDomainError("PROJECT_CARD_BATCH_CONFLICT", "the card batch changed before deletion completed", 409);
    await tx.auditEvent.create({
      data: {
        id: randomUUID(),
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        action: "PROJECT_CARD_BATCH_DELETED",
        resourceType: "PROJECT_CARD_BATCH",
        resourceId: project.id,
        metadata: { workspaceId: input.workspaceId, projectId: project.id, deletedCount: cardIds.length },
      },
    });
    return { projectId: project.id, workspaceId: input.workspaceId, deletedCount: cardIds.length, cardIds };
  });
}
