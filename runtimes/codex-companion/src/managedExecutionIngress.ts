import type { CodexAppServerTransport } from "./codexAppServerProcess.js";
import { CodexExecutionHost } from "./codexExecutionHost.js";
import type { CodexExecutionAdmission } from "./admission.js";
import {
  ManagedExecutionWorkspaceLifecycle,
  type ManagedExecutionRunBinding,
  type ManagedExecutionWorkspaceContext,
} from "./managedExecutionWorkspace.js";

export interface ManagedCodexExecutionIngressOptions {
  lifecycle: ManagedExecutionWorkspaceLifecycle;
  /** Construct the app-server transport only after lifecycle admission. */
  createTransport: (context: ManagedExecutionWorkspaceContext) => CodexAppServerTransport | Promise<CodexAppServerTransport>;
  /** Construct the existing admission adapter for the exact admitted binding. */
  createAdmission: (context: ManagedExecutionWorkspaceContext) => CodexExecutionAdmission | Promise<CodexExecutionAdmission>;
}

export interface ManagedCodexExecutionContext {
  readonly workspace: ManagedExecutionWorkspaceContext;
  readonly host: CodexExecutionHost;
}

/**
 * Single write-capable Codex ingress. The lifecycle owns workspace creation,
 * Goal/worktree binding, custody readback, and canonical overlap checks. A
 * host is constructed only inside the admitted callback and is always pinned
 * to the isolated workspace with `requireIsolatedWorkspace: true`.
 */
export class ManagedCodexExecutionIngress {
  constructor(private readonly options: ManagedCodexExecutionIngressOptions) {}

  async run<T>(
    binding: ManagedExecutionRunBinding & { branchRef: string },
    callback: (context: ManagedCodexExecutionContext) => Promise<T>,
  ): Promise<T> {
    if (typeof callback !== "function") throw new Error("MANAGED_INGRESS_CALLBACK_REQUIRED: a managed execution callback is required.");
    if (typeof binding?.branchRef !== "string" || binding.branchRef.trim() === "") {
      throw new Error("GOAL_BRANCH_REQUIRED: managed write ingress requires a named Goal branch.");
    }

    return this.options.lifecycle.run(binding, async workspace => {
      const transport = await this.options.createTransport(workspace);
      const admission = await this.options.createAdmission(workspace);
      if (!transport || typeof transport.request !== "function") throw new Error("MANAGED_INGRESS_TRANSPORT_REQUIRED: a Codex app-server transport is required.");
      if (!admission || typeof admission.admitTurnStart !== "function") throw new Error("MANAGED_INGRESS_ADMISSION_REQUIRED: an execution admission adapter is required.");

      const host = new CodexExecutionHost({
        binding: workspace.binding,
        repository: workspace.repository,
        lease: workspace.lease,
        transport,
        admission,
        repositoryPath: workspace.repositoryPath,
        isolatedWorkspace: workspace,
        requireIsolatedWorkspace: true,
      });
      try {
        return await callback({ workspace, host });
      } finally {
        await host.close();
      }
    });
  }
}
