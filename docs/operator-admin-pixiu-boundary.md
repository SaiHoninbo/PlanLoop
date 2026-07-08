# Operator Admin Pixiu Boundary

## Purpose

This docs-only product surface spec defines the boundary between PlanLoopMCP
operator/admin surface planning and Pixiu.

## Scope

This document positions the two systems so future planning does not merge them
accidentally.

## Non-Goals

This document does not define:

- product integration implementation
- workflow automation behavior
- executor behavior
- enterprise control-plane behavior

## PlanLoopMCP Positioning

In this batch, PlanLoopMCP remains a repo/local governance and operator review
surface.

Its operator/admin product surface is about:

- status visibility
- governance review surfaces
- execution-boundary visibility
- safety-boundary visibility
- metadata-only root visibility

## Pixiu Positioning

Pixiu remains a separate agent workflow / IDE governance system.

This batch does not move Pixiu workflow governance into PlanLoopMCP.

This batch does not turn PlanLoopMCP into Pixiu's enterprise control plane.

## Must Not Migrate Into This Batch

The following must not migrate into this batch:

- workflow automation activation
- executor behavior
- enterprise control plane
- customer-facing admin
- commercial SaaS surface
- runtime root management
- IDE agent governance authority

## Level Boundary

Level 1 internal team admin remains a protected internal operator surface.

It is not:

- organization tenancy
- customer-facing SaaS admin
- an enterprise control plane
- an IDE governance surface

## Safety Boundary

This batch defines product surface boundaries only.

Future implementation, integration, or shared governance behavior would require
separate gates and separate product decisions.
