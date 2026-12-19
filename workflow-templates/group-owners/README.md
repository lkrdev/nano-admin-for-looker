# Group Owners (`group-owners`)

Delegated onboarding and membership management for Looker Groups. Enables designated group owners to manage members, pending invites, co-owners, and child subgroups without exposing user profile, credential, role, or attribute mutations.

## Overview

| Feature Area | Config Key | Defaults |
|---|---|---|
| [1. Ownership & Subgroup Hierarchy](#1-ownership--subgroup-hierarchy-ownership_attribute_name-include_subgroups) | `ownership_attribute_name`, `include_subgroups` | `"nano_admin_group_owners"`, `true` |
| [2. User Scope & Candidate Search](#2-user-scope--candidate-search-user_id_limitation) | `user_id_limitation` | `mode: "scope_groups_minus_privileged"` |
| [3. Member Management](#3-member-management-membershipsallow_add_users-membershipsallow_remove_users) | `memberships.allow_add_users`, `memberships.allow_remove_users` | `true`, `true` |
| [4. Invitee Approval & Pending Invites](#4-invitee-approval--pending-invites-invitee_approval) | `invitee_approval`, `invite_attribute_name`, `invite_expiration_hours` | `"direct"`, `"nano_admin_group_invites"`, `168` |
| [5. Co-Owner Management](#5-co-owner-management-membershipsallow_edit_owners) | `memberships.allow_edit_owners` | `true` |
| [6. Child Subgroup Management](#6-child-subgroup-management-memberships) | `allow_add_existing_groups`, `allow_remove_child_groups`, `allow_create_subgroups` | All `false` |

---

## Feature Reference

### 1. Ownership & Subgroup Hierarchy (`ownership_attribute_name`, `include_subgroups`)

Defines which Looker Groups an invoking user owns and can manage.

- **Parameters**
  - `ownership_attribute_name` *(default: `"nano_admin_group_owners"`)* — Looker user attribute stored on each target group to declare its owners.
  - `include_subgroups` *(default: `true`)* — When `true`, owners of a parent group can also view and manage its descendant child subgroups.
- **Capabilities**
  - Displays all owned groups in an expandable hierarchy table showing member counts, owner counts, assigned Looker roles, and pending invite counts.
  - Opens a per-group detail modal with tabs for **Members**, **Owners**, and **Subgroups**.
- **Rules & Safeguards**
  - **Canonical JSON specifier format**: Group attribute values use a JSON array of owner objects `[{"u":"<user_id>"},{"g":"<group_id>"}]` (e.g., `[{"u":"1"},{"g":"10"}]`), where `{"u":"<id>"}` grants ownership to a specific user and `{"g":"<id>"}` grants ownership to all members of that group.
  - **Manageability enforcement**: Every group inspection and mutation verifies that the target group is directly owned by the invoking user (or is a descendant subgroup when `include_subgroups: true`).

---

### 2. User Scope & Candidate Search (`user_id_limitation`)

Controls which Looker users can be discovered, invited, added, removed, or assigned as group owners.

- **Parameters**
  - `mode` *(default: `"scope_groups_minus_privileged"`)* — Determines which users are eligible:
    - `"scope_groups_minus_privileged"`: Users in the invoking user's active Scope Groups (excluding Looker Admins and Service Accounts).
    - `"scope_groups"`: Users in the invoking user's active Scope Groups (including privileged accounts).
    - `"exclude_privileged"`: All non-Admin, non-Service Account users on the instance.
    - `"self"`: Only the invoking user.
    - `"none"`: All users on the instance.
  - `attribute_name` *(default: `"nano_admin_is_workflow_scope_group"`)* — User attribute marking Scope Groups when set to `"yes"`.
  - `include_subgroups` *(default: `true`)* — Whether Scope Group resolution also includes members and descendant groups beneath child subgroups (set to `false` to restrict to direct Scope Group members only).
- **Capabilities**
  - Both the **Add Member** and **Add Owner (User)** pickers show up to **25** initial eligible users and provide a submit-to-search box (press **Enter** or click **Search**) to search by name, email, or numeric user ID.
  - Displays a truncation notice when more than 25 users match, prompting the owner to narrow with a search term.
- **Rules & Safeguards**
  - **Fail-closed default**: In `scope_groups*` modes, if the invoking user belongs to no active Scope Groups, no candidate users are exposed until Scope Groups are configured or `mode` is explicitly changed (e.g., to `"exclude_privileged"`).
  - **Privileged exclusion**: In `scope_groups_minus_privileged` and `exclude_privileged` modes, Looker Admins and Service Accounts are excluded from search results and blocked from mutations.
  - **Disabled users excluded**: Disabled user accounts are excluded from candidate search results.

---

### 3. Member Management (`memberships.allow_add_users`, `memberships.allow_remove_users`)

Adds (or invites) users to an owned group and removes existing members.

- **Parameters**
  - `memberships.allow_add_users` *(default: `true`)* — Add or invite eligible users to owned groups.
  - `memberships.allow_remove_users` *(default: `true`)* — Remove existing members from owned groups.
- **Capabilities**
  - Displays current group members with local filtering by name, email, or ID.
  - Adds users directly (when `invitee_approval: "auto"`) or sends a pending invite (when `invitee_approval: "direct"`).
  - Removes members from owned groups.
- **Rules & Safeguards**
  - Both adding/inviting and removing a user verify that the target user is within the active `user_id_limitation` scope.

---

### 4. Invitee Approval & Pending Invites (`invitee_approval`)

Requires explicit consent from invitees before adding them to a group (enabled by default).

- **Parameters**
  - `invitee_approval` *(default: `"direct"`)* — Controls how `allow_add_users` adds members:
    - `"direct"`: Records a pending invite that the invitee must accept before being added to the group.
    - `"auto"`: Adds the user to the group immediately without invitee approval.
  - `invite_attribute_name` *(default: `"nano_admin_group_invites"`)* — Looker user attribute stored on the target group for pending invites (auto-created with `user_can_view: false, user_can_edit: false` if it does not exist).
  - `invite_expiration_hours` *(default: `168`, i.e., 7 days)* — Number of hours before a pending invite expires.
- **Capabilities**
  - **Owner view**: Lists active pending invites with expiration timestamps and a **Cancel** action; displays a shareable invite link (`#/<workflowId>/invites`) when an invite is sent.
  - **Invitee view (`Pending Invites`)**: Allows any authorized user to view their active invites—including the group's Looker roles and any workflows that use the group as a Scope Group—and **Accept** or **Decline** each invite.
- **Rules & Safeguards**
  - **Storage format & expiration**: Pending invites are stored as a JSON array of `{"u":"<user_id>","ts":<epoch_ms>}` entries; future-dated, malformed, and expired entries are rejected and automatically pruned.
  - **Self-service boundaries**: Users can only view, accept, or decline invites addressed to their own Looker user ID; expired or missing invites are rejected.

---

### 5. Co-Owner Management (`memberships.allow_edit_owners`)

Adds or removes user (`{"u":"<id>"}`) and group (`{"g":"<id>"}`) owners on an owned group.

- **Parameters**
  - `memberships.allow_edit_owners` *(default: `true`)* — Add or remove owners on owned groups.
- **Capabilities**
  - Lists current user and group owners on the **Owners** tab.
  - Adds a user owner (via submit-to-search user picker) or a group owner (from eligible groups), and removes existing owners.
- **Rules & Safeguards**
  - **User owners**: Target user must pass the active `user_id_limitation` check.
  - **Group owners**: Target group must be an eligible candidate group (excluding `All Users` and disallowed in `self` mode), and when adding a group owner under an active `user_id_limitation`, **every member** of the target group is verified to be within scope.

---

### 6. Child Subgroup Management (`memberships`)

Links existing groups as child subgroups, unlinks child subgroups, or creates new subgroups under an owned group.

- **Parameters**
  - `memberships.allow_add_existing_groups` *(default: `false`)* — Attach an existing group as a child subgroup.
  - `memberships.allow_remove_child_groups` *(default: `false`)* — Detach a child subgroup from its parent.
  - `memberships.allow_create_subgroups` *(default: `false`)* — Create a new Looker group and immediately attach it as a child subgroup.
- **Capabilities**
  - Lists direct child subgroups with member counts, owner counts, and quick navigation into each subgroup's detail modal.
  - Attaches existing eligible groups, detaches child subgroups, or creates new child subgroups.
- **Rules & Safeguards**
  - **Cycle prevention**: A group cannot be added as a child of itself or of any of its own ancestor groups.
  - **Scope & manageability**: Candidate child groups exclude `All Users`, must fall within allowed scope groups, and (when `include_subgroups: true`) must already be manageable by the invoking owner.

---

## Example Configuration (`index.md`)

```yaml
workflows:
  - id: "group-owners-onboarding"
    label: "Group Owners & Onboarding"
    template: "group-owners"
    authorized_groups:
      - "3"
    parameters:
      ownership_attribute_name: "nano_admin_group_owners"
      include_subgroups: true
      invitee_approval: "direct"
      invite_attribute_name: "nano_admin_group_invites"
      invite_expiration_hours: 168
      user_id_limitation:
        mode: "scope_groups_minus_privileged"
        attribute_name: "nano_admin_is_workflow_scope_group"
        include_subgroups: true
      memberships:
        allow_add_users: true
        allow_remove_users: true
        allow_edit_owners: true
        allow_add_existing_groups: false
        allow_remove_child_groups: false
        allow_create_subgroups: false
```
