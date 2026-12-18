# User Management (`user-management`)

Delegated user administration for Looker. Enables scoped admins to view and manage users—their **profiles, group memberships, roles, user attributes, folder access, credentials/sessions, and telemetry/scheduled plans**—without requiring full Looker Admin privileges.

## Overview

| Feature Area | Config Key | View Default | Mutation Defaults |
|---|---|---|---|
| [1. User Directory & Scope](#1-user-directory--scope-user_id_limitation) | `user_id_limitation` | `scope_groups_minus_privileged` | — |
| [2. Profile & Lifecycle](#2-profile--lifecycle-profile) | `profile` | Always visible for in-scope users | All `false` |
| [3. Group Memberships](#3-group-memberships-groups) | `groups` | `allow_view: true` | `allow_edit: false` |
| [4. Role Assignments](#4-role-assignments-roles) | `roles` | `allow_view: true` | `allow_edit: false` |
| [5. User Attributes](#5-user-attributes-user_attributes) | `user_attributes` | All `false` (hidden) | All `false` |
| [6. Folder & Content Access](#6-folder--content-access-folder_access) | `folder_access` | `allow_view: true` | `allow_edit: false` |
| [7. Credentials & Sessions](#7-credentials--sessions-credentials) | `credentials` | Visible on Profile & Security tab | All `false` |
| [8. Telemetry & Scheduled Plans](#8-telemetry--scheduled-plans-telemetry) | `telemetry` | `allow_view_metrics: true` | `allow_manage_schedules: false` |

> **Least-privilege default:** Every mutation flag defaults to `false` when omitted from `parameters`.

---

## Feature Reference

### 1. User Directory & Scope (`user_id_limitation`)

Defines which Looker users appear in the directory and can be inspected or modified by the invoking admin.

- **Parameters**
  - `mode` *(default: `"scope_groups_minus_privileged"`)* — Determines which users are in scope:
    - `"scope_groups_minus_privileged"`: Users in the admin's active Scope Groups and all descendant subgroups, excluding Looker Admins and Service Accounts.
    - `"scope_groups"`: Users in the admin's active Scope Groups and all descendant subgroups (including privileged accounts).
    - `"exclude_privileged"`: All non-Admin, non-Service Account users on the instance.
    - `"self"`: Only the invoking user.
    - `"none"`: All users on the instance.
  - `attribute_name` *(default: `"nano_admin_is_workflow_scope_group"`)* — Looker user attribute that designates a group as a Scope Group when its group value is `"yes"` (case-insensitive).
  - `include_subgroups` *(default: `true`)* — Whether Scope Group user resolution also includes users in descendant child subgroups (set to `false` to restrict to direct Scope Group members only).
- **Capabilities**
  - Lists in-scope users with name, email, active/disabled status, shared Scope Groups, manageable group memberships, and direct roles.
  - Opens a per-user detail view whose tabs are shown or hidden based on the configured `allow_view` / capability flags.
- **Rules & Safeguards**
  - **Privileged account exclusion** (`scope_groups_minus_privileged` and `exclude_privileged`):
    - Excludes Looker Service Accounts (`is_service_account: true`).
    - Excludes Looker Admins—any user with `is_admin`, or holding an Admin role (named `"Admin"`, or with `all_access`, `unlimited`, or `administer` permissions) either directly or inherited through any group or parent group.
  - **Subgroup inclusion** (`scope_groups*` modes):
    - Automatically includes users in all direct and indirect child groups (unlimited hops) beneath the admin's active Scope Groups.
  - **Field visibility**:
    - Directory summaries and user details omit group memberships when `groups.allow_view: false` (and always strip out-of-scope external group IDs from summaries), omit roles when `roles.allow_view: false`, and omit personal/home folder IDs when `folder_access.allow_view: false`.

---

### 2. Profile & Lifecycle (`profile`)

Creates new users and manages core identity fields and account status.

- **Parameters**
  - `allow_create` *(default: `false`)* — Create new Looker users.
  - `allow_update_name` *(default: `false`)* — Update `first_name` and `last_name`.
  - `allow_update_email` *(default: `false`)* — Update an existing user's email address (and gate email credential changes/deletions).
  - `allow_disable` *(default: `false`)* — Disable or re-enable users (`is_disabled`).
  - `allow_delete` *(default: `false`)* — Permanently delete users.
- **Capabilities**
  - Create a user with name, email, initial disabled state, initial group assignments, initial editable user attributes, and optional email credentials / welcome email.
  - Edit an existing user's first name, last name, or email address.
  - Toggle account enabled/disabled state or delete the user.
- **Rules & Safeguards**
  - **User creation (`allow_create`)**:
    - Requires at least a first name, last name, or email.
    - **Scope Group requirement**: In `scope_groups*` modes, at least one of the admin's active Scope Groups must be selected. Active Scope Groups are assigned immediately after user creation (prior to child groups, attributes, or email credentials) with no rollback on downstream warnings, preventing orphaned out-of-scope users.
    - **Interaction with `groups.allow_edit`**: When `groups.allow_edit: false`, creation in `scope_groups*` modes allows assigning only the admin's active Scope Groups (no subgroups or other groups); in non-`scope_groups*` modes, no groups may be assigned at creation. All requested groups are also validated against the manageable group hierarchy and role-escalation rules.
    - **Required initial attributes**: Pre-validated before creating the user. Attributes with `must_match_admin` default to the admin's value if omitted and reject mismatches; attributes with `allowed_values` or `must_match_scope_group` are required on creation.
    - **Email credentials & welcome email**: Email credentials are created only if `credentials.allow_email_credentials: true`; a welcome password-reset email is sent only if requested and `credentials.allow_password_reset: true`.
  - **Email validation (creation and updates)**:
    - Rejects malformed addresses and wildcard/special characters (`%`, `,`, `^`, whitespace).
    - Requires the target email's domain to match the invoking admin's email domain.
    - Checks for exact case-insensitive duplicate emails (`409 Conflict` on match) without revealing conflicting user IDs.

---

### 3. Group Memberships (`groups`)

Views and modifies a user's memberships in Looker groups within the admin's manageable hierarchy.

- **Parameters**
  - `allow_view` *(default: `true`)* — Show the Group Memberships tab and user group summaries.
  - `allow_edit` *(default: `false`)* — Add or remove users from manageable groups.
- **Capabilities**
  - Displays **manageable groups** (indicating Scope Group vs. subgroup depth and membership status, with add/remove controls when `allow_edit: true`).
  - Displays **external groups** (the user's memberships outside the admin's manageable hierarchy) as read-only.
- **Rules & Safeguards**
  - **Manageable group scope**:
    - In `scope_groups*` modes: includes only the admin's active Scope Groups and all direct/indirect descendant child groups (unlimited hops). Other Looker groups the admin happens to belong to (e.g., `All Users`) are **not** manageable.
    - In `none` and `exclude_privileged` modes: starts from all Looker groups (still subject to role-escalation filtering).
    - In `self` mode: no groups are manageable.
  - **Role-escalation filtering**:
    - Evaluates all **transitive roles** on each candidate group (roles directly on the group plus roles inherited from ancestor parent groups).
    - Automatically blocks any group whose transitive roles include:
      - A Looker Admin role (`Admin`, `all_access`, `unlimited`, or `administer`),
      - A role outside `roles.allowed_role_ids` (when configured),
      - Permissions or models exceeding the invoking admin's effective capabilities, or
      - Any role that cannot be verified against the admin's capabilities.
  - **Final Scope Group removal warning**:
    - In `scope_groups*` modes, removing a user from their last remaining active Scope Group or last manageable group triggers a UI confirmation warning before execution, because the user will fall out of the admin's scope.

---

### 4. Role Assignments (`roles`)

Views direct and group-inherited roles and updates direct role assignments on an in-scope user.

- **Parameters**
  - `allow_view` *(default: `true`)* — Show the Role Assignments tab and direct role summaries.
  - `allow_edit` *(default: `false`)* — Modify direct role assignments.
  - `allowed_role_ids` *(default: `[]`)* — Optional allowlist of Looker role IDs that may be assigned (when empty, all non-Admin roles within the admin's capability subset are eligible).
- **Capabilities**
  - Displays all roles with direct assignment status, group-inherited sources (listing which of the user's groups grant each role), permissions, models, and assignability.
  - Updates the target user's direct role assignments.
- **Rules & Safeguards**
  - **Admin role hard block**:
    - Looker Admin roles (`Admin`, `all_access`, `unlimited`, or `administer`) can **never** be assigned, even if the invoking user is a Looker Admin.
  - **Per-(permission, model) subsetting**:
    - Effective admin capabilities combine the admin's direct and group-inherited roles without cross-role flattening (holding permission `A` on model `X` and permission `B` on model `Y` does not allow granting a role with permission `A` on model `Y`).
    - A role is assignable only if every `(permission, model)` pair it grants is covered by the admin's effective capabilities and (when non-empty) its ID is in `allowed_role_ids`.
  - **Preservation of out-of-scope roles**:
    - Saving direct roles automatically preserves any existing direct roles on the target user that are not assignable by the invoking admin.

---

### 5. User Attributes (`user_attributes`)

Views, sets, and clears user-level attribute values (overrides) using a 4-stage policy chain (`matched attributes[]` → `implicit default_system` → `default_in_scope` → `default_global`). All permissions default to `false`, hiding attributes completely unless explicitly enabled.

- **Parameters**
  - `use_scope_prefix` *(default: `false`)* — When `true`, matches Looker user attribute names against prefixes set on the admin's active Scope Group(s) via `scope_prefix_attribute` and applies `default_in_scope` to matching attributes.
  - `scope_prefix_attribute` *(default: `"nano_admin_object_scope_prefix"`)* — Name of the Looker user attribute set on Scope Groups holding the tenant's allowed attribute prefix (for example, `tenant_a_`). Used when `use_scope_prefix: true`.
  - `default_global` *(optional policy object; all permissions default to `false`)* — Fallback policy applied to attributes that do not match an entry in `attributes[]` or an active Scope Group prefix.
  - `default_in_scope` *(optional policy object; when omitted, falls through to `default_global`)* — Policy applied to non-system attributes whose name starts with an active Scope Group prefix when `use_scope_prefix: true`.
  - `attributes` *(default: `[]`)* — Exact-name per-attribute policy overrides (highest precedence). Each entry uses the same policy fields below, plus:
    - `name` *(required, string)* — Exact Looker user attribute name.
    - `in_scope` *(optional, `string[] | "all"`)* — Controls when this override applies while `use_scope_prefix: true`:
      - **Omitted (default)**: Safe intersection — applies only when the attribute's name starts with one of the admin's active Scope Group prefixes.
      - **`["<prefix>", ...]`**: Unions this attribute into scope for admins whose active Scope Group(s) hold at least one of the listed prefixes (useful for legacy non-prefixed attributes belonging to a specific tenant).
      - **`"all"`**: Unions this attribute into scope for all authorized admins on the workflow regardless of prefix (useful for globally editable attributes like `locale`).
  - **Policy Object Fields** (shared identically by `default_global`, `default_in_scope`, and every `attributes[]` entry):
    - `allow_view_values` *(default: `false`)* — Show the attribute, its effective value (unless hidden in Looker), and its inheritance `Source` (`User`, `Group <Name>`, or `Default`).
    - `allow_set_values` *(default: `false`)* — Allow setting user-level value overrides. When `allow_set_values: true` and `allow_view_values: false`, the attribute operates as **write-only** (its current value is masked).
    - `allow_clear_values` *(default: `false`)* — Allow clearing user-level overrides so the user reverts to their group/default value (requires `allow_set_values: true`).
    - `value_rule` *(default: `"any"`)* — Value constraint applied when setting values: `"any"`, `"allowed_values"`, `"must_match_admin"`, or `"must_match_scope_group"`.
    - `allowed_values` *(optional, string[])* — Permitted values when `value_rule: "allowed_values"`.
- **Capabilities**
  - Displays attributes where the resolved policy grants `allow_view_values` or `allow_set_values`, showing current value (masked for Looker hidden or write-only attributes), inheritance `Source`, active rule, and set/clear actions.
  - Automatically hides the User Attributes tab when no configured tier permits viewing or setting any attribute values.
- **Rules & Safeguards**
  - **Deterministic 4-stage policy chain**: For each non-hard-blocked Looker attribute, Nano-Admin applies the first matching stage:
    1. **Matched `attributes[]`** (highest precedence: matching `in_scope: [<prefix>]` first, then omitted `in_scope` when the attribute name matches an active prefix, then `in_scope: "all"`) — can explicitly allow with rules (including Looker system attributes such as `locale`) or explicitly deny (`allow_view_values: false, allow_set_values: false`) to hide a specific attribute.
    2. **Implicit `default_system`**: Any Looker system attribute (`is_system: true`) not matched in `attributes[]` resolves to all-`false` (hidden & non-editable) and never falls through to `default_in_scope` or `default_global`.
    3. **`default_in_scope`**: Applied when `use_scope_prefix: true`, `default_in_scope` is explicitly configured, and the attribute name starts with an active Scope Group prefix. If `default_in_scope` is omitted, evaluation falls through to `default_global`.
    4. **`default_global`**: Fallback policy (defaults to all-`false` when omitted).
  - **Existence hiding & fail-closed prefix scoping**:
    - Any attribute whose resolved policy has `allow_view_values: false` and `allow_set_values: false` is completely omitted from view responses and rejected on mutations.
    - When `use_scope_prefix: true`, if `scope_prefix_attribute` is empty, missing from Looker, or has no non-empty non-wildcard (`*`) value on the admin's active Scope Groups, zero attributes match `default_in_scope` and all unmatched attributes fall through to `default_global`.
  - **Hard-blocked attributes** (always hidden and non-editable regardless of configuration):
    - Nano-Admin internal/control attributes (`nano_admin_challenge`, `nano_admin_admin_extension_nano_admin_challenge`, `nano_admin_is_workflow_scope_group`, `nano_admin_group_owners`, `nano_admin_object_scope_prefix`).
    - Any `user_id_limitation.attribute_name`, `ownership_attribute_name`, or `user_attributes.scope_prefix_attribute` configured on any workflow in `index.md`.
  - **Value validation rules**:
    - `"any"`: Accepts any value.
    - `"allowed_values"`: Value must match one of the configured `allowed_values: [...]`.
    - `"must_match_admin"`: Value must match the invoking admin's own value for that attribute.
    - `"must_match_scope_group"`: Value must match a group value configured on at least one of the admin's active Scope Groups.

---

### 6. Folder & Content Access (`folder_access`)

Browses scoped shared folders and manages direct user access grants (`view` or `edit`).

- **Parameters**
  - `allow_view` *(default: `true`)* — Show the Folder Access tab and folder IDs on user details.
  - `allow_edit` *(default: `false`)* — Grant, update, or revoke direct user access on editable folders.
- **Capabilities**
  - Displays each scoped folder's access mode (`Inherits Parent` vs. `Custom Access`), effective permission (`edit`, `view`, or `none`), group-inherited grants (for the target user's groups), and direct user grant.
  - Supports searching by **folder name or ID** and filtering by **parent folder** (via the parent dropdown or by clicking any folder name in the table to drill into its subfolders).
  - Returns up to **25** matching folders per query and displays a truncation notice when additional matching folders exist.
  - Grants `view` or `edit` direct access or revokes existing direct access on editable folders.
- **Rules & Safeguards**
  - **Scope & inheritance**:
    - Personal folders (`is_personal`, `is_personal_descendant`) are always excluded.
    - In `scope_groups*` modes: a folder is in scope if one of the admin's **manageable Scope Groups or non-escalating subgroups** holds `view` or `edit` access on it, or if it inherits (`inherits: true`) from an in-scope parent folder.
    - **Detached subfolders (`inherits: false`)** do **not** inherit parent Scope Group access—they require their own Scope Group grant to appear in scope.
    - Folder access held by the admin only via non-Scope groups or personal direct grants does not bring a folder into scope.
    - In `none` and `exclude_privileged` modes: all non-personal folders are in scope up to `edit`.
  - **Custom-access requirement**:
    - Direct user grants and revokes are permitted **only** on custom-access folders (`inherits: false`); folders that inherit from a parent are read-only.
  - **Permission capping, downgrades & revocations**:
    - Granted access is capped at `max_grantable_permission` (the highest permission held by the admin's Scope Groups on that folder: `view` or `edit`).
    - Delegated admins may downgrade (`edit` → `view`) or revoke an in-scope user's existing direct grant on an in-scope custom-access folder, even if their Scope Groups only hold `view` on that folder.

---

### 7. Credentials & Sessions (`credentials`)

Inspects login methods and active sessions, and performs scoped credential recovery and session revocation.

- **Parameters**
  - `allow_email_credentials` *(default: `false`)* — Create or delete email credentials.
  - `allow_password_reset` *(default: `false`)* — Trigger password-reset emails.
  - `allow_totp_reset` *(default: `false`)* — Reset 2FA/TOTP credentials.
  - `allow_session_revoke` *(default: `false`)* — Revoke individual active user sessions.
- **Capabilities**
  - Displays email credential status (email, created/last-login timestamps, disabled and forced-reset flags), TOTP enrollment status, linked SSO providers (SAML, OIDC, Google, LDAP, Looker OpenID), and active sessions (browser, OS, IP, location, login type, created time).
  - Sends password reset emails, creates/deletes email credentials, resets TOTP, or revokes individual sessions according to enabled flags.
- **Rules & Safeguards**
  - **API3 credentials excluded**: API3 keys are never shown or manageable, preventing credential impersonation.
  - **Email-only password resets**: Always uses Looker's email reset delivery (`send_user_credentials_email_password_reset`) and never returns password-reset URLs to the browser.
  - **Email credential alignment with `profile.allow_update_email`**:
    - Creating email credentials for an email-less user or with an address different from the user's current email requires `profile.allow_update_email: true`.
    - Deleting email credentials requires **both** `credentials.allow_email_credentials: true` and `profile.allow_update_email: true`.

---

### 8. Telemetry & Scheduled Plans (`telemetry`)

Displays 30-day user activity telemetry and provides guarded management of user-owned scheduled deliveries.

- **Parameters**
  - `allow_view_metrics` *(default: `true`)* — Display 30-day `system__activity` usage cards.
  - `allow_manage_schedules` *(default: `false`)* — Disable or reassign user-owned scheduled plans.
- **Capabilities**
  - **30-day metrics**: Query volume and approximate usage minutes, active vs. total owned schedules, scheduled job runs, Conversational Analytics conversations and queries, and optional billing events (omitted gracefully when the billing dataset is not configured).
  - **Scheduled plans list**: Displays user-owned schedules with summary fields (name, enabled/disabled status, crontab or datagroup trigger) with disable and reassign controls when `allow_manage_schedules: true`.
  - **Partial-failure resilience**: If an individual telemetry query or schedule lookup fails, a warning banner is shown without hiding the remaining data.
- **Rules & Safeguards**
  - **Ownership verification & payload minimization**:
    - Schedule ownership is verified before every mutation; orphaned or system schedules not owned by the target user are rejected.
    - Schedule responses return summary fields only—destinations, filter strings, and query definitions are stripped.
  - **Disable and reassign only**:
    - Deleting schedules and re-enabling disabled schedules are both blocked; owners must review and re-enable schedules directly in Looker.
    - Reassigning a schedule is restricted to another **active, in-scope** user, automatically sets `enabled: false`, and returns a Looker review URL (dashboard, look, or `/admin/scheduled_jobs`) for the new owner.

---

## Example Configuration (`index.md`)

```yaml
workflows:
  - id: "department-user-admin"
    label: "Department User Management"
    description: "Manage department users, group memberships, roles, attributes, folder access, and schedules."
    template: "user-management"
    authorized_groups:
      - "10"
    parameters:
      user_id_limitation:
        mode: "scope_groups_minus_privileged"
        attribute_name: "nano_admin_is_workflow_scope_group"
        include_subgroups: true
      profile:
        allow_create: false
        allow_update_name: true
        allow_update_email: false
        allow_disable: true
        allow_delete: false
      credentials:
        allow_email_credentials: false
        allow_password_reset: true
        allow_totp_reset: true
        allow_session_revoke: true
      groups:
        allow_view: true
        allow_edit: true
      roles:
        allow_view: true
        allow_edit: true
        allowed_role_ids: []
      user_attributes:
        use_scope_prefix: true
        scope_prefix_attribute: "nano_admin_object_scope_prefix"
        default_global:
          allow_view_values: false
          allow_set_values: false
          allow_clear_values: false
        default_in_scope:
          allow_view_values: true
          allow_set_values: true
          allow_clear_values: true
          value_rule: "any"
        attributes:
          # Explicitly hide an attribute (for example, even if scope prefix matches)
          - name: "tenant_a_internal_cost_center"
            allow_view_values: false
            allow_set_values: false
          # Union a legacy non-prefixed attribute into scope only for tenant_a_ admins
          - name: "legacy_cost_center"
            in_scope: ["tenant_a_"]
            allow_view_values: true
            allow_set_values: true
            value_rule: "any"
          # Union a shared/global attribute into scope for all authorized admins
          - name: "locale"
            in_scope: "all"
            allow_view_values: true
            allow_set_values: true
            value_rule: "allowed_values"
            allowed_values: ["en_US", "fr_FR", "de_DE"]
      folder_access:
        allow_view: true
        allow_edit: true
      telemetry:
        allow_view_metrics: true
        allow_manage_schedules: true
```

### Alternative `user_attributes` Configuration: Shared Non-Prefixed Attributes (`use_scope_prefix: false`)

When managing shared, non-prefixed attributes across an instance (where value-level rules like `must_match_scope_group` or `must_match_admin` enforce tenant boundaries instead of attribute-name prefixes), leave `use_scope_prefix` at its `false` default:

```yaml
      user_attributes:
        use_scope_prefix: false
        default_global:
          allow_view_values: false
          allow_set_values: false
        attributes:
          - name: "department"
            allow_view_values: true
            allow_set_values: true
            value_rule: "must_match_scope_group"
          - name: "region"
            allow_view_values: true
            allow_set_values: true
            value_rule: "must_match_admin"
          - name: "data_tier"
            allow_view_values: true
            allow_set_values: true
            allow_clear_values: true
            value_rule: "allowed_values"
            allowed_values: ["standard", "restricted"]
```
