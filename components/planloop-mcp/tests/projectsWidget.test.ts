import test from "node:test";
import assert from "node:assert/strict";
import { PROJECTS_INTERACTIVE_SURFACE_DOMAIN, PROJECTS_INTERACTIVE_SURFACE_HTML, PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE, PROJECTS_INTERACTIVE_SURFACE_URI } from "../src/apps/projectsInteractiveSurface.js";
import vm from "node:vm";

test("Projects widget is a dedicated Cloud-backed surface with ephemeral widget state only", () => {
  assert.equal(PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE, "text/html;profile=mcp-app");
  assert.equal(PROJECTS_INTERACTIVE_SURFACE_URI, "ui://planloop/projects/v1.html");
  assert.equal(PROJECTS_INTERACTIVE_SURFACE_DOMAIN, "https://projects-mcp.foodiebro.tech");
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /projects_list/);
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /project_cards_batch_delete/);
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /setWidgetState/);
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /selectedProjectId/);
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /selectedCardIds/);
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /presentationState/);
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /card-summary/);
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /textContent/);
  assert.doesNotMatch(PROJECTS_INTERACTIVE_SURFACE_HTML, /projectsPrototypeCards/);
  assert.doesNotMatch(PROJECTS_INTERACTIVE_SURFACE_HTML, /demo-cs-android-loading/);
  assert.doesNotMatch(PROJECTS_INTERACTIVE_SURFACE_HTML, /localStorage/);
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /default-src 'none'/);
  assert.match(PROJECTS_INTERACTIVE_SURFACE_HTML, /requestDisplayMode/);
});

const workspaceId = "00000000-0000-4000-8000-000000000001";
const projectId = "00000000-0000-4000-8000-000000000002";
const cardId = "00000000-0000-4000-8000-000000000003";
const project = { id: projectId, organizationId: "00000000-0000-4000-8000-000000000004", workspaceId, name: "Projects", createdByUserId: "00000000-0000-4000-8000-000000000005", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
const card = { id: cardId, organizationId: project.organizationId, workspaceId, projectId, title: "Existing card", createdByUserId: project.createdByUserId, createdAt: project.createdAt, updatedAt: project.updatedAt, deletedAt: null };

class WidgetNode {
  className = "";
  value = "";
  type = "";
  checked = false;
  disabled = false;
  children: WidgetNode[] = [];
  private listeners: Record<string, () => void> = {};
  private text = "";
  constructor(private readonly attributes: Record<string, string> = {}) {}
  get textContent(): string { return this.text; }
  set textContent(value: string) { this.text = value; this.children = []; }
  addEventListener(type: string, callback: () => void): void { this.listeners[type] = callback; }
  getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
  append(...children: WidgetNode[]): void { this.children.push(...children); }
  dispatch(type: string): void { this.listeners[type]?.(); }
}

async function mountWidget(callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>) {
  const ids = ["status", "workspace", "reload", "project", "new-project", "project-name", "card-title", "add-card", "selected-count", "select-all", "clear-all", "delete", "card-summary", "cards", "fullscreen"];
  const nodes = Object.fromEntries(ids.map(id => [id, new WidgetNode()])) as Record<string, WidgetNode>;
  const persisted: Array<Record<string, unknown>> = [];
  const window = {
    parent: { postMessage(): void {} },
    openai: {
      toolInput: { workspaceId },
      widgetState: {},
      callTool,
      setWidgetState(next: Record<string, unknown>): void { persisted.push(next); },
    },
    addEventListener(): void {},
  };
  const document = {
    getElementById(id: string): WidgetNode { return nodes[id]; },
    createElement(): WidgetNode { return new WidgetNode(); },
  };
  const inlineScript = PROJECTS_INTERACTIVE_SURFACE_HTML.split("<script>")[1]?.split("</script>")[0];
  assert.ok(inlineScript);
  vm.runInNewContext(inlineScript, { window, document });
  await new Promise(resolve => setTimeout(resolve, 0));
  await Promise.resolve();
  return { nodes, persisted };
}

function toolError(code: string): { isError: true; content: [{ type: "text"; text: string }] } {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: code }) }] };
}

test("Projects widget keeps the draft and reports a Card-create isError", async () => {
  const calls: string[] = [];
  const mounted = await mountWidget(async name => {
    calls.push(name);
    if (name === "projects_list") return { structuredContent: { projects: [project] } };
    if (name === "project_cards_list") return { structuredContent: { cards: [card] } };
    return toolError("CLOUD_UNAVAILABLE");
  });
  mounted.nodes["card-title"].value = "Keep this draft";
  mounted.nodes["add-card"].dispatch("click");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(mounted.nodes["card-title"].value, "Keep this draft");
  assert.match(mounted.nodes["status"].textContent, /temporarily unavailable/);
  assert.doesNotMatch(mounted.nodes["status"].textContent, /Card added/);
  assert.equal(calls.filter(name => name === "project_cards_list").length, 1);
  assert.equal(mounted.nodes["card-summary"].textContent, "Cards: 1");
});

test("Projects widget clears the Card draft only after a successful Card create", async () => {
  let cardLists = 0;
  const mounted = await mountWidget(async name => {
    if (name === "projects_list") return { structuredContent: { projects: [project] } };
    if (name === "project_cards_list") { cardLists += 1; return { structuredContent: { cards: [card] } }; }
    if (name === "project_card_create") return { structuredContent: { card } };
    return toolError("CLOUD_UNAVAILABLE");
  });
  mounted.nodes["card-title"].value = "Created card";
  mounted.nodes["add-card"].dispatch("click");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(mounted.nodes["card-title"].value, "");
  assert.match(mounted.nodes["status"].textContent, /Card added/);
  assert.equal(cardLists, 2);
  assert.equal(mounted.nodes["card-summary"].textContent, "Cards: 1");
});

test("Projects widget preserves selection and visible Cards after batch-delete isError", async () => {
  const mounted = await mountWidget(async name => {
    if (name === "projects_list") return { structuredContent: { projects: [project] } };
    if (name === "project_cards_list") return { structuredContent: { cards: [card] } };
    return toolError("CONFLICT");
  });
  const checkbox = mounted.nodes["cards"].children[0]?.children[0];
  assert.ok(checkbox);
  checkbox.checked = true;
  checkbox.dispatch("change");
  assert.equal(mounted.nodes["selected-count"].textContent, "1 selected");
  mounted.nodes["delete"].dispatch("click");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(mounted.nodes["selected-count"].textContent, "1 selected");
  assert.equal(mounted.nodes["cards"].children.length, 1);
  assert.equal(mounted.nodes["cards"].children[0]?.children[1]?.textContent, card.title);
  assert.equal(mounted.nodes["card-summary"].textContent, "Cards: 1");
  assert.match(mounted.nodes["status"].textContent, /temporarily unavailable/);
  assert.doesNotMatch(mounted.nodes["status"].textContent, /Cards deleted/);
});

test("Projects widget clears selection only after a successful batch delete and reload", async () => {
  let cardLists = 0;
  const mounted = await mountWidget(async name => {
    if (name === "projects_list") return { structuredContent: { projects: [project] } };
    if (name === "project_cards_list") { cardLists += 1; return { structuredContent: { cards: [card] } }; }
    if (name === "project_cards_batch_delete") return { structuredContent: { projectId, workspaceId, deletedCount: 1, cardIds: [cardId] } };
    return toolError("CLOUD_UNAVAILABLE");
  });
  const checkbox = mounted.nodes["cards"].children[0]?.children[0];
  assert.ok(checkbox);
  checkbox.checked = true;
  checkbox.dispatch("change");
  mounted.nodes["delete"].dispatch("click");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(mounted.nodes["selected-count"].textContent, "0 selected");
  assert.equal(mounted.nodes["cards"].children.length, 1);
  assert.equal(cardLists, 2);
  assert.equal(mounted.nodes["card-summary"].textContent, "Cards: 1");
  assert.match(mounted.nodes["status"].textContent, /Cards deleted/);
});

test("Projects widget maps AUTH_REQUIRED to sign-in-required UI", async () => {
  const mounted = await mountWidget(async name => name === "projects_list" ? toolError("AUTH_REQUIRED") : toolError("CLOUD_UNAVAILABLE"));
  assert.match(mounted.nodes["status"].textContent, /Sign-in is required/);
});
