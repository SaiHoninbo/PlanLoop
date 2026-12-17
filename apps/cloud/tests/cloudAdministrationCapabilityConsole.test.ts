import { describe, expect, it } from "vitest";
import { runInNewContext } from "node:vm";
import { createCloudAdministrationPage } from "../src/cloudAdministrationConsole.js";

class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  readonly listeners = new Map<string, (...args: any[]) => unknown>();
  readonly dataset: Record<string, string> = {};
  textContent = "";
  className = "";
  hidden = false;
  disabled = false;
  type = "";
  selected = false;
  valueText = "";

  constructor(tagName = "div", readonly id = "") {
    this.tagName = tagName;
  }

  get options(): FakeElement[] {
    return this.tagName === "select" ? this.children : [];
  }

  get value(): string {
    if (this.tagName === "select") return this.children.find(item => item.selected)?.value || this.children[0]?.value || "";
    return this.valueText;
  }

  set value(value: string) {
    this.valueText = String(value);
    if (this.tagName === "select") {
      for (const child of this.children) child.selected = child.value === this.valueText;
    }
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      if (this.tagName === "select" && this.children.length === 0) node.selected = true;
      this.children.push(node);
    }
  }

  querySelector(selector: string): FakeElement | null {
    const value = /^\[value="([^"]+)"\]$/u.exec(selector)?.[1];
    return value === undefined ? null : this.children.find(item => item.value === value) ?? null;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children.splice(0, this.children.length);
    this.append(...nodes);
  }

  addEventListener(name: string, listener: (...args: any[]) => unknown): void {
    this.listeners.set(name, listener);
  }
}

describe("Cloud administration capability console", () => {
  it("renders workspace analytics and recommendation controls with a per-response nonce", () => {
    const page = createCloudAdministrationPage();

    expect(page.html).toContain('id="capability-usage-panel"');
    expect(page.html).toContain('id="workspace-capability-catalog"');
    expect(page.html).toContain('id="capability-analytics-window"');
    expect(page.html).toContain('id="capability-recommend"');
    expect(page.html).toContain('id="capability-runtime-unverified"');
    expect(page.html).toContain("/capabilities/analytics?windowDays=");
    expect(page.html).toContain("/capabilities/recommendations");
    expect(page.html).toContain('style nonce="' + page.nonce + '"');
    expect(page.html).toContain('<script nonce="' + page.nonce + '">');
  });

  it("renders platform lifecycle actions while leaving publication evidence server-authoritative", () => {
    const page = createCloudAdministrationPage();

    expect(page.html).toContain('id="platform-capability-panel"');
    expect(page.html).toContain('id="capability-draft-form"');
    expect(page.html).toContain('id="platform-capabilities"');
    expect(page.html).toContain("/v1/platform/capabilities/");
    expect(page.html).toContain("/runtime-evidence/refresh");
    expect(page.html).toContain("expectedRevision: capability.revision");
    expect(page.html).toContain("Trusted publication evidence is read from Cloud records");
    expect(page.html).toContain("This transition cannot be undone.");
  });

  it("reads and approves Cloud and Native MCP latest deployment identities independently", () => {
    const page = createCloudAdministrationPage();

    expect(page.html).toContain('id="deployment-identity-targets"');
    expect(page.html).toContain("/v1/platform/deployment-identities/");
    expect(page.html).toContain("/approve");
    expect(page.html).toContain('["CLOUD", "NATIVE_MCP"]');
    expect(page.html).toContain("Approve displayed latest deployment");
    expect(page.html).toContain('"Service: " + targetIdentity.serviceName');
    expect(page.html).toContain('"Environment: " + targetIdentity.environmentName');
    expect(page.html).toContain('"Commit: " + targetIdentity.commitSha');
    expect(page.html).toContain('"Deployment: " + latest.deploymentId');
    expect(page.html).toContain("JSON.stringify({ workspaceId, deploymentId: latest.deploymentId })");
    expect(page.html).toContain("approval.sourceCustodyRecordDigest === custody.recordDigest");
    expect(page.html).toContain("approval.identityDigest === latestIdentityDigest");
    expect(page.html).toContain("readback?.latestIdentityDigest");
    expect(page.html).toContain('readback?.liveIdentityStatus || "UNAVAILABLE"');
    expect(page.html).toContain('detail("Live identity status", readback.liveIdentityStatus || "UNAVAILABLE")');
    expect(page.html).toContain('&& liveIdentityStatus === "MATCH"');
    expect(page.html).toContain('readback.liveIdentityStatus === "MATCH"');
    expect(page.html).toContain("Approval is disabled until the live target identity matches the latest custody.");
    expect(page.html).toContain("Approval stopped because the latest live identity status is");
    expect(page.html).toContain("Pending reapproval: latest target identity digest is not available in the readback.");
  });

  it("switches from workspace admin to platform_operator without stale approval context or admin requests", async () => {
    const page = createCloudAdministrationPage();
    const script = page.html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    const calls: string[] = [];
    const confirmationMessages: string[] = [];
    const approvalBodies: Array<{ workspaceId: string; deploymentId: string }> = [];
    const elements = new Map<string, FakeElement>();
    for (const id of [
      "workspace-select", "password-change", "capability-analytics-window", "capability-draft-form",
    ]) {
      elements.set(id, new FakeElement(id.endsWith("-select") || id.endsWith("-window") ? "select" : "form", id));
    }
    const panels = new FakeElement("section", "panels"); panels.hidden = true; elements.set("panels", panels);
    const invitationRole = new FakeElement("select", "invitation-role");
    const workspaceOwnerOption = new FakeElement("option"); workspaceOwnerOption.value = "workspace_owner";
    invitationRole.append(workspaceOwnerOption); elements.set("invitation-role", invitationRole);
    const document = {
      getElementById: (id: string) => {
        let element = elements.get(id);
        if (!element) { element = new FakeElement("div", id); elements.set(id, element); }
        return element;
      },
      createElement: (tagName: string) => new FakeElement(tagName),
      createTextNode: (value: string) => {
        const node = new FakeElement("#text");
        node.textContent = value;
        return node;
      },
    };
    const jsonResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    const cloudIdentity = {
      target: "CLOUD",
      providerId: "RAILWAY",
      projectId: "project-cloud",
      projectName: "PlanLoop",
      environmentId: "production",
      environmentName: "Production",
      serviceId: "service-cloud",
      serviceName: "planloop-cloud",
      repository: "foodiebro/planloop",
      branch: "main",
      deploymentId: "operator-cloud-deployment",
      commitSha: "a".repeat(40),
      sourceTree: "b".repeat(40),
    };
    const nativeIdentity = {
      ...cloudIdentity,
      target: "NATIVE_MCP",
      serviceId: "service-native",
      serviceName: "planloop-cloud-native-mcp",
      deploymentId: "operator-native-deployment",
      commitSha: "c".repeat(40),
      sourceTree: "d".repeat(40),
    };
    const identityDigest = "e".repeat(64);
    const custodyRecordDigest = "f".repeat(64);
    let cloudApproval: Record<string, unknown> | null = null;
    const targetReadback = (target: "CLOUD" | "NATIVE_MCP", workspaceId: string) => {
      if (workspaceId !== "workspace-operator-only") {
        return { target, approval: null, latestCustody: null, latestIdentityDigest: null, liveIdentityStatus: "NO_CUSTODY" };
      }
      const identity = target === "CLOUD" ? cloudIdentity : nativeIdentity;
      const latestCustody = {
        deploymentId: identity.deploymentId,
        environment: identity.environmentName,
        service: identity.serviceName,
        sourceCommit: identity.commitSha,
        sourceTree: identity.sourceTree,
        recordDigest: target === "CLOUD" ? custodyRecordDigest : "1".repeat(64),
        targetIdentity: { ...identity, identityDigest: target === "CLOUD" ? identityDigest : "2".repeat(64) },
        trustEvidence: { issuer: "https://token.actions.githubusercontent.com" },
      };
      const approval = target === "CLOUD" ? cloudApproval : null;
      return {
        target,
        approval,
        latestCustody,
        latestIdentityDigest: target === "CLOUD" ? identityDigest : "2".repeat(64),
        liveIdentityStatus: "MATCH",
      };
    };
    const fetch = async (url: string, options: { method?: string; body?: string } = {}) => {
      calls.push(url);
      const parsed = new URL(url, "https://planloop.example");
      if (parsed.pathname === "/v1/admin/workspaces") {
        return jsonResponse({
          account: { email: "operator@example.test", active: true },
          workspaces: [
            { workspaceId: "workspace-admin", displayName: "Admin workspace", role: "workspace_admin" },
            { workspaceId: "workspace-operator-only", displayName: "Platform-only workspace", role: "platform_operator" },
          ],
        });
      }
      if (parsed.pathname === "/v1/admin/workspaces/workspace-admin") {
        return jsonResponse({
          account: { email: "operator@example.test", active: true },
          workspace: { organizationName: "Previous organization", name: "Previous admin workspace", id: "workspace-admin" },
          actor: { role: "workspace_admin", membershipId: "membership-admin" },
          members: [], repositories: [], devices: [], sessions: [], truncated: {},
        });
      }
      if (parsed.pathname === "/v1/admin/workspaces/workspace-admin/invitations") return jsonResponse({ invitations: [] });
      if (parsed.pathname === "/v1/workspaces/workspace-admin/capabilities") return jsonResponse({ capabilities: [] });
      if (parsed.pathname === "/v1/workspaces/workspace-admin/capabilities/analytics") {
        return jsonResponse({
          workspaceId: "workspace-admin",
          windowDays: 30,
          totals: { used: 0, succeeded: 0, failed: 0, unmetDemand: 0, recommended: 0 },
          capabilities: [],
          runtimeReportedUnverified: { totals: { used: 0, succeeded: 0, failed: 0, unmetDemand: 0 }, capabilities: [] },
        });
      }
      if (parsed.pathname === "/v1/workspaces/workspace-admin/capabilities/recommendations") return jsonResponse({ recommendations: [] });
      if (parsed.pathname === "/v1/platform/capabilities") return jsonResponse({ capabilities: [] });
      if (parsed.pathname === "/v1/platform/deployment-identities/CLOUD" || parsed.pathname === "/v1/platform/deployment-identities/NATIVE_MCP") {
        const target = parsed.pathname.endsWith("/CLOUD") ? "CLOUD" : "NATIVE_MCP";
        return jsonResponse(targetReadback(target, parsed.searchParams.get("workspaceId") || ""));
      }
      if (parsed.pathname === "/v1/platform/deployment-identities/CLOUD/approve") {
        const body = JSON.parse(options.body || "{}");
        approvalBodies.push(body);
        cloudApproval = {
          status: "APPROVED",
          target: "CLOUD",
          identityDigest,
          sourceCustodyRecordDigest: custodyRecordDigest,
          identity: cloudIdentity,
          approvedAt: "2026-12-16T00:00:00.000Z",
        };
        return jsonResponse(cloudApproval);
      }
      throw new Error("Unexpected request: " + url);
    };

    runInNewContext(script!, {
      URLSearchParams,
      Node: FakeElement,
      document,
      fetch,
      location: { search: "", origin: "https://planloop.example" },
      window: { confirm: (message: string) => { confirmationMessages.push(message); return true; } },
      console,
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(elements.get("panels")?.hidden).toBe(false);
    expect(elements.get("workspace-admin-content")?.hidden).toBe(false);
    const select = elements.get("workspace-select")!;
    select.value = "1";
    await select.listeners.get("change")?.();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(elements.get("workspace-admin-content")?.hidden).toBe(true);
    expect(elements.get("deployment-identity-targets")?.children).toHaveLength(2);
    expect(calls).toContain("/v1/platform/capabilities");
    expect(calls.filter(url => url === "/v1/platform/deployment-identities/CLOUD?workspaceId=workspace-operator-only").length).toBeGreaterThan(0);
    expect(calls.filter(url => url === "/v1/platform/deployment-identities/NATIVE_MCP?workspaceId=workspace-operator-only").length).toBeGreaterThan(0);
    expect(calls.some(url => url === "/v1/admin/workspaces/workspace-operator-only")).toBe(false);
    expect(calls.some(url => url.includes("/v1/workspaces/workspace-operator-only/capabilities"))).toBe(false);

    const findButton = (node: FakeElement): FakeElement | null => {
      if (node.textContent === "Approve displayed latest deployment") return node;
      for (const child of node.children) {
        const result = findButton(child);
        if (result) return result;
      }
      return null;
    };
    const approve = findButton(elements.get("deployment-identity-targets")!);
    expect(approve?.disabled).toBe(false);
    await approve?.listeners.get("click")?.();
    expect(confirmationMessages).toHaveLength(1);
    expect(confirmationMessages[0]).toContain("workspace Platform-only workspace?");
    expect(confirmationMessages[0]).not.toContain("Previous organization / Previous admin workspace");
    expect(approvalBodies).toEqual([{ workspaceId: "workspace-operator-only", deploymentId: "operator-cloud-deployment" }]);
  });
});
