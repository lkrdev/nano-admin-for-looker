# Kill Long-Running Queries Workflow Template

## Overview

The `kill-queries` workflow template provides a full-page interface (`mount_type: "page"`) for inspecting active running Looker queries, filtering them within administrator-defined policy bounds, and terminating selected queries in a single click.

When opened, the page automatically loads a snapshot preview of matching running queries with all matching rows pre-selected so operators can immediately review and terminate them with one click, or refine the selection using runtime, connection, model, and source filters.

---

## Parameters

Configure these properties under your workflow entry in `index.md`:

- **`template`**: *(Required, string)* Must be `"kill-queries"`.
- **`mount_type`**: *(Optional, string)* Controls UI rendering mode. Defaults to `"page"`.
- **`parameters`**: *(Optional, object)*
  - **Runtime Policy Bounds**:
    - **`min_runtime_seconds`**: *(Optional, number)* Hard minimum runtime floor in seconds. Users cannot preview or terminate queries running for less than this duration. Defaults to `600` (10 minutes).
    - **`max_runtime_seconds`**: *(Optional, number)* Hard maximum runtime ceiling in seconds. When set, queries running longer than this duration cannot be previewed or terminated. Omit for no upper bound.
  - **Default UI Filters**:
    - **`default_min_runtime_seconds`**: *(Optional, number)* Initial minimum age filter value shown in the UI. Clamped to at least `min_runtime_seconds`.
    - **`default_max_runtime_seconds`**: *(Optional, number)* Initial maximum age filter value shown in the UI. Clamped to at most `max_runtime_seconds` when configured.
    - **`default_connection`**: *(Optional, string)* Initial connection filter pre-selected when the page loads.
    - **`default_model`**: *(Optional, string)* Initial LookML model filter pre-selected when the page loads.
    - **`default_source`**: *(Optional, string)* Initial query source filter pre-selected when the page loads (for example, `explore`, `dashboard`, or `regenerator`).
  - **Scope & Allowlists**:
    - **`user_id_limitation`**: *(Optional, object)* Restricts which users' running queries can be viewed and terminated.
      - **`mode`**: *(Optional, string)* `"none"` (default), `"self"` (only the current user's queries), or `"scope_groups"` (queries belonging to users in the current user's shared scope groups).
      - **`attribute_name`**: *(Optional, string)* Name of the Looker user attribute marking scope groups. Defaults to `"nano_admin_is_workflow_scope_group"`.
      - **`include_subgroups`**: *(Optional, boolean)* When `mode` is `"scope_groups"`, whether to include members of nested subgroups. Defaults to `true`.
    - **`allowed_connections`**: *(Optional, string[])* Static allowlist of database connection names eligible for preview and termination.
    - **`allowed_models`**: *(Optional, string[])* Static allowlist of LookML model names eligible for preview and termination.
    - **`filter_options_mode`**: *(Optional, string)* Controls which options appear in the Connection and Model filter dropdowns:
      - **`"in_scope_queries"`** *(default)*: Surfaces only connections and models present in the current user's eligible running queries (even when `allowed_connections` / `allowed_models` are configured).
      - **`"all_allowed"`**: Immediately surfaces all configured `allowed_connections` and `allowed_models` for faster static filter loading (falling back to in-scope queries for any allowlist that is omitted).
    - **`exclude_sources`**: *(Optional, string[])* List of query sources to exclude from preview and termination (for example, `["scheduled_task"]`). Empty by default so stalled PDT builds (`regenerator`) are included unless explicitly excluded.

---

## Capabilities

- **Auto-Loaded Query Preview**: Scans active Looker queries on page load and displays runtime, user, model/explore, connection, source, status, and task ID, along with a banner indicating how long ago the preview was refreshed and an inline refresh button.
- **Single-Click Termination with Selection Control**: Pre-selects all matching previewed queries by default so users can terminate them in a single click, while also supporting individual row checkboxes and Select All toggling.
- **Interactive Filtering**: Filter previewed queries by minimum age, maximum age, connection, LookML model, and source, with one-click reset back to configured defaults.
- **Dynamic or Static Filter Options**: Automatically populates connection and model dropdowns from only the eligible running queries (preventing out-of-scope connection names from appearing), or uses configured static allowlists when provided.

---

## Rules & Safeguards

- **Policy Bounds Cannot Be Bypassed**: User-supplied filters are always clamped to the configured `min_runtime_seconds`, `max_runtime_seconds`, `allowed_connections`, `allowed_models`, `exclude_sources`, and `user_id_limitation` boundaries.
- **Re-Validation at Termination Time**: Every selected `query_task_id` is re-checked against currently running queries and policy bounds before termination. Queries that have already finished or fall outside policy scope are safely skipped and reported.
- **No Raw SQL Exposure**: Raw SQL statements are stripped from preview responses so sensitive query text is never exposed to the browser.
- **Scope-Aware Visibility**: When `user_id_limitation` is enabled, both the query preview table and dynamically derived connection/model dropdowns reflect only queries owned by in-scope users.

---

## Example Configurations for `index.md`

### Example 1: Self-Service / Team Query Terminator (Dynamic Scoped Connections)

```yaml
workflows:
  - id: "kill_team_queries"
    label: "Kill Long-Running Team Queries"
    description: "Preview and terminate stalled queries for your team."
    template: "kill-queries"
    mount_type: "page"
    authorized_groups:
      - "1"
      - "12"
    parameters:
      min_runtime_seconds: 300
      default_min_runtime_seconds: 600
      user_id_limitation:
        mode: "scope_groups"
        include_subgroups: true
```

### Example 2: Warehouse-Specific Terminator with Static Allowlists

```yaml
workflows:
  - id: "kill_warehouse_queries"
    label: "Kill Stalled BigQuery Queries & PDTs"
    description: "Inspect and cancel long-running BigQuery queries and stalled PDT builds."
    template: "kill-queries"
    mount_type: "page"
    authorized_groups:
      - "1"
    parameters:
      min_runtime_seconds: 600
      max_runtime_seconds: 14400
      default_min_runtime_seconds: 1800
      allowed_connections:
        - "bigquery_prod"
        - "bigquery_analytics"
      allowed_models:
        - "sales"
        - "marketing"
      filter_options_mode: "all_allowed"
      exclude_sources:
        - "scheduled_task"
```
