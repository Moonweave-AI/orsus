/** Names of the tools in each Cantilune group. @module dsh-cantilune-tools/tool-groups */

/** Model tool names in the four independently selectable groups. */
export const cantiluneToolGroups = {
  space: ['project_graph_overview', 'project_graph_expand', 'project_graph_path', 'project_graph_changes', 'project_graph_inspect', 'project_execution_next', 'project_checkpoint', 'project_command', 'canti_space_query', 'canti_space_apply', 'canti_team_query', 'canti_team_apply', 'canti_activity_undo', 'canti_project_query', 'canti_project_apply', 'canti_project_plan', 'canti_project_run'],
  content: ['data_tree_query', 'data_object_read', 'data_reference_resolve', 'data_change_apply', 'data_history_query', 'data_snapshot_create', 'data_change_observe', 'canti_content_find', 'canti_content_read', 'canti_content_edit', 'canti_content_organize'],
  work: ['project_review_request', 'canti_task_query', 'canti_task_apply', 'canti_task_plan', 'canti_task_transition', 'canti_review_decide', 'canti_review_request'],
  agency: ['canti_agent_dispatch', 'canti_agent_observe', 'canti_agent_control', 'canti_artifact_submit'],
} as const
