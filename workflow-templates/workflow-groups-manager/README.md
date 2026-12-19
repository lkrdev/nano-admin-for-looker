# Workflow Groups Manager Template

## Overview

The `workflow-groups-manager` workflow template provides a centralized interface to **audit** and (when explicitly enabled for privileged administrators) **provision and remediate** Nano-Admin **Scope Groups**, **Group Ownership**, and **Workflow Access Controls**.

Because `workflow-groups-manager` manages the control-plane metadata that defines security boundaries for other workflows, it is **read-only by default** (`allow_mutations: false`). Most organizations should declare this template **twice** in `index.md`:
1. A **read-only Audit** workflow shared broadly with security, platform, or team leads.
2. A **mutating Admin/Setup** workflow (`allow_mutations: true`) locked down to Looker Admins and/or explicitly named operators via `restrict_to_users`.

---

## Parameters

- **`default_attribute_name`** *(optional, string, default: `"nano_admin_is_workflow_scope_group"`)*: Default Looker user attribute name used to tag Scope Groups.
- **`default_ownership_attribute_name`** *(optional, string, default: `"nano_admin_group_owners"`)*: Default Looker user attribute name used to store Group Ownership specifiers.
- **`allow_mutations`** *(optional, boolean, default: `false`)*:
  - When `false` (default), only read-only audit and inspection actions are permitted (`get_groups_audit`, `inspect_group`), and provisioning/mutation controls are hidden in the UI.
  - When `true`, enables Scope Group creation/tagging, Group Ownership updates, user-override cleanup, and Scope Group member removal for remediation.
- **`restrict_to_users`** *(optional, array of `<user_id>` strings and/or `{ is_admin: true }`)*:
  - Secondary user-level authorization check evaluated in addition to `authorized_groups`.
  - When `allow_mutations: true` and `restrict_to_users` is omitted, defaults to **`[{ is_admin: true }]`** (requiring the invoking user to hold a Looker Admin role directly or via group hierarchy).
  - Accepts Looker user IDs (e.g. `"42"`), `{ is_admin: true }`, or a combination of both (e.g. `[{ is_admin: true }, "42"]`). An empty array `[]` fails closed.
  - When `allow_mutations: false` and `restrict_to_users` is omitted, access is governed by `authorized_groups` alone.

---

## Capabilities

- **Setup Health & Security Audit**:
  - Audits compatible workflows, active Scope Group workflows, Scope Group user attribute definitions, group tagging, `authorized_groups` validity/emptiness, subgroup depth, privileged Scope Group members, and `group-owners` overlap warnings.
  - Flags user-level Scope Group attribute misconfigurations and categorizes active users into **0**, **1**, and **2+** Scope Groups.
- **Control-Plane Provisioning & Remediation** *(requires `allow_mutations: true` and passing `restrict_to_users`)*:
  - Create Scope Group user attributes, create/tag Scope Groups, assign/remove Group Owners, clear misconfigured user-level attribute overrides, and remove members from active Scope Groups for remediation.

---

## Rules & Safeguards

- **Read-Only by Default**: All mutating actions are blocked (`403 Forbidden`) unless `allow_mutations: true` is explicitly set.
- **Double Authorization for Control-Plane Mutations**: Mutating workflows default `restrict_to_users` to `[{ is_admin: true }]`, verifying that the invoking user is a real Looker Admin (or explicitly named in `restrict_to_users`) in addition to belonging to `authorized_groups`.
- **Footgun Protection on Scope Group Tagging**: Even for authorized mutating admins, `toggle_group_scope(enable: true)` blocks tagging Looker's built-in `All Users` group, Looker Admin groups (direct or transitive), and groups referenced in any workflow's `authorized_groups` as Scope Groups. Untagging (`enable: false`) remains permitted so misconfigurations can always be remediated.
- **Protected Control Attributes**: Looker system attributes, Nano-Admin challenge attributes (`*_nano_admin_challenge`), and scope-prefix control attributes (`nano_admin_object_scope_prefix`) are always blocked, and Scope Group vs. Group Ownership attributes cannot be mutated cross-purpose.

---

## Recommended Configuration: Dual-Workflow Setup (`index.md`)

Declare `workflow-groups-manager` **twice** so a broader group can inspect audits safely while only Looker Admins (or named break-glass operators) can modify control-plane group metadata:

```yaml
workflows:
  # 1. Read-Only Audit Workflow (safe to share with platform/security/team leads)
  - id: "workflow-groups-audit"
    label: "Workflow Groups Audit (Read-Only)"
    description: "Inspect Scope Groups, Group Ownership, and Workflow Access health checks."
    template: "workflow-groups-manager"
    authorized_groups:
      - "1" # All Users or Platform/Security Auditors group
    parameters:
      default_attribute_name: "nano_admin_is_workflow_scope_group"
      default_ownership_attribute_name: "nano_admin_group_owners"
      allow_mutations: false

  # 2. Privileged Admin / Setup Workflow (mutations enabled, restricted to Looker Admins / named users)
  - id: "workflow-groups-admin"
    label: "Workflow Groups Admin"
    description: "Provision and remediate Scope Groups and Group Ownership (Looker Admins only)."
    template: "workflow-groups-manager"
    authorized_groups:
      - "2" # Admin / Platform Owners group
    parameters:
      default_attribute_name: "nano_admin_is_workflow_scope_group"
      default_ownership_attribute_name: "nano_admin_group_owners"
      allow_mutations: true
      restrict_to_users:
        - is_admin: true
        # Optional: also authorize a specific non-Admin operator by Looker user ID
        # - "42"
```
