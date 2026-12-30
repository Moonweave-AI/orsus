<!-- 英文源文件由 scripts/gen-doc-graphs.ts 生成；本中文文件是通过双语配对维护的经评审对侧。
     更新时先运行 `pnpm run gen-doc-graphs` 更新英文，再更新本文件并运行 `pnpm run verify-translation-pairing --write docs/capability-seams.md` 重新记录配对。 -->

# 能力 Seams 与核心服务

[English](capability-seams.md) | 中文

服务可以是核心主干服务、可替换的能力 seam、组合包／组合点或独立服务。下图展示了拥有服务声明的包、已知实现包，以及直接消费该服务的包。

```mermaid
flowchart LR
  pkg_experimental_browser_use_electron_tab["experimental-browser-use-electron-tab"]
  svc_agentBrowserTabs["ctx.agentBrowserTabs<br/>Per-agent Electron browser tab lifecycle"]
  pkg_experimental_auto_review["experimental-auto-review"]
  svc_autoReview["ctx.autoReview<br/>Contextual automated risk reviewer"]
  pkg_experimental_computer_use_env["experimental-computer-use-env"]
  svc_computerEnvironmentThumbnails["ctx.computerEnvironmentThumbnails<br/>Virtual computer thumbnail cache"]
  pkg_experimental_environment_docker["experimental-environment-docker"]
  svc_containerRuntime["ctx.containerRuntime<br/>Docker container runtime service"]
  pkg_cua["cua"]
  svc_cuaRouter["ctx.cuaRouter<br/>Deterministic CUA action router"]
  svc_cuaSkillStore["ctx.cuaSkillStore<br/>Learned CUA skill store"]
  pkg_subagent["subagent"]
  svc_harnessFleet["ctx.harnessFleet<br/>Subagent harness fleet controller"]
  svc_harnessRegistry["ctx.harnessRegistry<br/>Subagent harness adapter registry"]
  svc_harnessScheduler["ctx.harnessScheduler<br/>Subagent harness run scheduler"]
  pkg_experimental_computer_use_host_screen["experimental-computer-use-host-screen"]
  svc_hostScreen["ctx.hostScreen<br/>Host screen capture and input control"]
  pkg_experimental_screen_session["experimental-screen-session"]
  svc_screenSession["ctx.screenSession<br/>Interactive screen sharing session service"]
  pkg_experimental_environment_ssh["experimental-environment-ssh"]
  svc_sshProfiles["ctx.sshProfiles<br/>Saved SSH environment profiles"]
  pkg_client_locale["client-locale"]
  svc_interfaceLanguage["ctx.interfaceLanguage<br/>Interface language of Host sentences"]
  pkg_experimental_workspace_comms["experimental-workspace-comms"]
  svc_swarmHistory["ctx.swarmHistory<br/>Swarm timeline and backfill service"]
  pkg_feed_collector["feed-collector"]
  svc_desktopFeedProvider["ctx.desktopFeedProvider<br/>Desktop feed collection channel"]
  pkg_desktop_host["desktop-host"]
  svc_feedController["ctx.feedController<br/>Feed catalog and authorized reader"]
  pkg_client_ui_feed["client-ui-feed"]
  pkg_experimental_api_messages["experimental-api-messages"]
  svc_messageController["ctx.messageController<br/>Local message management Remote"]
  pkg_experimental_client_ui_customize["experimental-client-ui-customize"]
  svc_wechatFeedOnboarding["ctx.wechatFeedOnboarding<br/>Local WeChat article source setup"]
  pkg_experimental_messages["experimental-messages"]
  svc_wechatMessageFeedProvider["ctx.wechatMessageFeedProvider<br/>Delivered WeChat article reader"]
  pkg_experimental_client_ui_cot_translation["experimental-client-ui-cot-translation"]
  svc_cotTranslation["ctx.cotTranslation<br/>Reasoning translation Remote"]
  pkg_experimental_translator["experimental-translator"]
  svc_translator["ctx.translator<br/>Anonymous text translation"]
  pkg_hmr["hmr"]
  svc_hmr["ctx.hmr<br/>Serialized module and configuration reloads"]
  pkg_app_boot["app-boot"]
  pkg_client_ui_plugin_manager["client-ui-plugin-manager"]
  svc_pluginRegistryProbe["ctx.pluginRegistryProbe<br/>Host registry response comparison"]
  pkg_plugin_manager["plugin-manager"]
  svc_pluginManager["ctx.pluginManager<br/>Current-profile plugin and bundle management"]
  pkg_plugin_market["plugin-market"]
  svc_pluginMarket["ctx.pluginMarket<br/>Plugin market index reader"]
  svc_profileContext["ctx.profileContext<br/>Launcher-owned profile data"]
  pkg_client_connection["client-connection"]
  svc_connection["ctx.connection<br/>Authenticated browser transport"]
  pkg_api_gateway["api-gateway"]
  pkg_host_frontend_static["host-frontend-static"]
  pkg_experimental_worktree["experimental-worktree"]
  svc_worktrees["ctx.worktrees<br/>Git worktree creation"]
  pkg_experimental_tool_worktree["experimental-tool-worktree"]
  pkg_working_directory["working-directory"]
  svc_workingDirectory["ctx.workingDirectory<br/>Session working directory"]
  pkg_tool_working_directory["tool-working-directory"]
  pkg_tool_fs["tool-fs"]
  pkg_tool_bash["tool-bash"]
  pkg_tool_pwsh["tool-pwsh"]
  pkg_sdk_jsonrpc_server["sdk-jsonrpc-server"]
  pkg_mcp_resources["mcp-resources"]
  svc_mcpResources["ctx.mcpResources<br/>Scoped MCP resource access"]
  pkg_mcp_client["mcp-client"]
  pkg_browser_use["browser-use"]
  svc_browserUse["ctx.browserUse<br/>Browser-use provider registration"]
  pkg_experimental_browser_use_playwright_mcp["experimental-browser-use-playwright-mcp"]
  pkg_experimental_browser_use_chrome_devtools_mcp["experimental-browser-use-chrome-devtools-mcp"]
  pkg_experimental_browser_use_stagehand_native["experimental-browser-use-stagehand-native"]
  pkg_experimental_browser_use_env["experimental-browser-use-env"]
  svc_browserEnvironment["ctx.browserEnvironment<br/>Environment browser runtime"]
  pkg_computer_use["computer-use"]
  svc_computerUse["ctx.computerUse<br/>Computer-use provider registration"]
  pkg_experimental_computer_use_cua_driver_mcp["experimental-computer-use-cua-driver-mcp"]
  pkg_experimental_computer_use_cua_driver_native["experimental-computer-use-cua-driver-native"]
  pkg_office_to_pdf["office-to-pdf"]
  svc_officeToPdf["ctx.officeToPdf<br/>Office to PDF conversion"]
  pkg_client_ui_sidebar_documentpreview["client-ui-sidebar-documentpreview"]
  pkg_attachment["attachment"]
  svc_attachments["ctx.attachments<br/>Durable binary attachment storage"]
  pkg_attachment_local["attachment-local"]
  pkg_api_session_controller["api-session-controller"]
  pkg_llm_pi_ai["llm-pi-ai"]
  pkg_llm_orsus["llm-orsus"]
  pkg_client_file_upload["client-file-upload"]
  svc_fileUploads["ctx.fileUploads<br/>Agent-scoped staged file uploads"]
  pkg_llm["llm"]
  svc_llm["ctx.llm<br/>LLM adapter registry"]
  pkg_llm_replay["llm-replay"]
  pkg_agent_loop["agent-loop"]
  pkg_compaction_basic["compaction-basic"]
  pkg_orsus_llm_api_extensions["orsus-llm-api-extensions"]
  svc_orsusLlmApiExtensions["ctx.orsusLlmApiExtensions<br/>Official Orsus request extensions"]
  pkg_session_log_orsus["session-log-orsus"]
  pkg_plugin_package_inventory_orsus["plugin-package-inventory-orsus"]
  pkg_token_meter["token-meter"]
  svc_tokenMeter["ctx.tokenMeter<br/>Replay token measurement"]
  pkg_compaction_tool_result_pruner["compaction-tool-result-pruner"]
  svc_toolResultPruner["ctx.toolResultPruner<br/>Model-free tool-result pruning"]
  pkg_session["session"]
  svc_sessions["ctx.sessions<br/>In-memory session store"]
  pkg_agent["agent"]
  pkg_session_persistence["session-persistence"]
  pkg_session_query["session-query"]
  pkg_session_query_sqlite["session-query-sqlite"]
  pkg_message_feedback["message-feedback"]
  pkg_experimental_api_speech_to_text["experimental-api-speech-to-text"]
  svc_speechController["ctx.speechController<br/>Experimental transcription Remote"]
  pkg_experimental_client_ui_knowledge["experimental-client-ui-knowledge"]
  svc_knowledgePage["ctx.knowledgePage<br/>Knowledge question Remote controller"]
  svc_sessionController["ctx.sessionController<br/>Host Session Remote controller"]
  svc_sessionFileReferences["ctx.sessionFileReferences<br/>Session-addressed file-reference Remote adapter"]
  svc_sessionSkillCatalog["ctx.sessionSkillCatalog<br/>Session-addressed skill Remote adapter"]
  pkg_api_job_controller["api-job-controller"]
  svc_jobController["ctx.jobController<br/>Host job Remote controller"]
  pkg_api_settings_controller["api-settings-controller"]
  svc_credentialsController["ctx.credentialsController<br/>Host credential-surface Remote controller"]
  svc_settingsController["ctx.settingsController<br/>Host settings-surface Remote controller"]
  pkg_member_preferences["member-preferences"]
  svc_memberPreferences["ctx.memberPreferences<br/>Per-member preference service"]
  svc_memberPreferencesController["ctx.memberPreferencesController<br/>Host member-preference Remote controller"]
  svc_pluginConfigController["ctx.pluginConfigController<br/>Host plugin-configuration Remote controller"]
  svc_skillFoldersController["ctx.skillFoldersController<br/>Host project-skill trust Remote controller"]
  svc_mcpController["ctx.mcpController<br/>Host MCP server Remote controller"]
  pkg_experimental_resident_profile_controller["experimental-resident-profile-controller"]
  svc_agentLifecycle["ctx.agentLifecycle<br/>Agent lifecycle service"]
  svc_agentStates["ctx.agentStates<br/>Shared agent state"]
  svc_agentManagement["ctx.agentManagement<br/>Member agent management service"]
  pkg_experimental_autonomy["experimental-autonomy"]
  svc_autonomyAllowances["ctx.autonomyAllowances<br/>Autonomy allowance service"]
  svc_autonomyAllowanceController["ctx.autonomyAllowanceController<br/>Autonomy allowance Remote controller"]
  pkg_api_workspace_files["api-workspace-files"]
  svc_workspaceFiles["ctx.workspaceFiles<br/>Host workspace file Remote service"]
  pkg_workspace_changes["workspace-changes"]
  svc_workspaceChanges["ctx.workspaceChanges<br/>Host per-turn changed-file summaries"]
  pkg_api_terminal_controller["api-terminal-controller"]
  svc_terminalController["ctx.terminalController<br/>Session interactive terminal Remote controller"]
  pkg_api_workspace_controller["api-workspace-controller"]
  svc_workspaceController["ctx.workspaceController<br/>Host Workspace Remote controller"]
  pkg_api_space_controller["api-space-controller"]
  svc_spaceController["ctx.spaceController<br/>Product space Remote controller"]
  pkg_client_ui_space["client-ui-space"]
  svc_nativeProjectRuns["ctx.nativeProjectRuns<br/>Durable native project execution"]
  svc_nativeReviews["ctx.nativeReviews<br/>Independent native review admission"]
  svc_teamController["ctx.teamController<br/>Team members and work Remote controller"]
  svc_directoryPickerController["ctx.directoryPickerController<br/>Host directory-picking Remote controller"]
  pkg_typert_registry["typert-registry"]
  svc_typert["ctx.typert<br/>Runtime type registry"]
  pkg_typert_loader["typert-loader"]
  svc_typertGateway["ctx.typertGateway<br/>Typert Host invocation gateway"]
  pkg_api_remote_access["api-remote-access"]
  svc_remoteAccess["ctx.remoteAccess<br/>Remote method access control"]
  svc_sessionPersistence["ctx.sessionPersistence<br/>Durable session persistence seam"]
  pkg_session_persistence_jsonl["session-persistence-jsonl"]
  pkg_hooks_claude_code["hooks-claude-code"]
  pkg_hooks_codex["hooks-codex"]
  pkg_config_editor["config-editor"]
  svc_configEditor["ctx.configEditor<br/>Profile configuration edits"]
  pkg_settings["settings"]
  pkg_agent_default_model["agent-default-model"]
  svc_settings["ctx.settings<br/>Plugin configuration forms"]
  pkg_tool_subagent["tool-subagent"]
  svc_subagentModelSelection["ctx.subagentModelSelection<br/>Subagent model-selection preference"]
  pkg_credentials["credentials"]
  svc_credentials["ctx.credentials<br/>Credential seam"]
  pkg_credentials_local["credentials-local"]
  pkg_experimental_environment_egress["experimental-environment-egress"]
  pkg_orsus_account["orsus-account"]
  svc_orsusAccount["ctx.orsusAccount<br/>Orsus account"]
  pkg_orsus_account_platform["orsus-account-platform"]
  pkg_api_account_controller["api-account-controller"]
  pkg_authorization["authorization"]
  svc_authorization["ctx.authorization<br/>Authorization flow registry"]
  pkg_client_product_analytics["client-product-analytics"]
  svc_productAnalytics["ctx.productAnalytics<br/>Desktop interaction collection"]
  pkg_otel["otel"]
  svc_otel["ctx.otel<br/>Shared OTel reporting channels"]
  pkg_host_product_telemetry_otel["host-product-telemetry-otel"]
  pkg_session_telemetry_otel["session-telemetry-otel"]
  svc_productTelemetry["ctx.productTelemetry<br/>Product usage event sender"]
  pkg_session_telemetry["session-telemetry"]
  svc_sessionTelemetry["ctx.sessionTelemetry<br/>Session telemetry seam"]
  pkg_storage["storage"]
  svc_storage["ctx.storage<br/>Non-session storage hub"]
  pkg_storage_json["storage-json"]
  pkg_storage_sqlite["storage-sqlite"]
  pkg_storage_domain["storage-domain"]
  svc_storageDomain["ctx.storageDomain<br/>Domain data facility"]
  pkg_workspace["workspace"]
  svc_messageFeedback["ctx.messageFeedback<br/>Lifecycle-bound message feedback"]
  pkg_command_feedback["command-feedback"]
  svc_sessionFeedback["ctx.sessionFeedback<br/>Session-level feedback recorder"]
  svc_workspaceRegistry["ctx.workspaceRegistry<br/>Workspace entity registry"]
  pkg_space["space"]
  svc_spaceRegistry["ctx.spaceRegistry<br/>Product space ledger"]
  pkg_data_tree["data-tree"]
  svc_dataTree["ctx.dataTree<br/>Authorized versioned source data"]
  pkg_data_sources["data-sources"]
  pkg_data_files["data-files"]
  pkg_workspace_tools["workspace-tools"]
  pkg_project_graph["project-graph"]
  svc_projectGraph["ctx.projectGraph<br/>Authorized project navigation"]
  svc_orsusTools["ctx.orsusTools<br/>Scoped native capability providers"]
  svc_sessionQuery["ctx.sessionQuery<br/>Session reads, traces, filters, and search"]
  pkg_session_reference["session-reference"]
  pkg_tool_session_query["tool-session-query"]
  pkg_file_reference["file-reference"]
  svc_fileReferences["ctx.fileReferences<br/>File reference discovery"]
  pkg_file_reference_local["file-reference-local"]
  svc_sessionReferenceResolver["ctx.sessionReferenceResolver<br/>Cross-session snapshot preparation"]
  pkg_session_title["session-title"]
  svc_sessionTitle["ctx.sessionTitle<br/>Log-backed session titles"]
  pkg_session_title_first_prompt_llm["session-title-first-prompt-llm"]
  pkg_session_title_all_prompts_llm["session-title-all-prompts-llm"]
  pkg_system_prompt["system-prompt"]
  svc_systemPrompt["ctx.systemPrompt<br/>System prompt assembly registry"]
  pkg_tools["tools"]
  pkg_tool_terminal["tool-terminal"]
  pkg_tool_web["tool-web"]
  svc_tools["ctx.tools<br/>Tool registry and guarded execution pipeline"]
  pkg_tool_ask_user["tool-ask-user"]
  pkg_tool_cordis["tool-cordis"]
  pkg_tool_skill["tool-skill"]
  pkg_tool_todo["tool-todo"]
  pkg_user_questions["user-questions"]
  svc_userQuestions["ctx.userQuestions<br/>Human question/answer seam"]
  pkg_plan_mode["plan-mode"]
  svc_planMode["ctx.planMode<br/>Plan collaboration state"]
  pkg_agent_preset_registry["agent-preset-registry"]
  svc_agentPresets["ctx.agentPresets<br/>Per-session agent composition"]
  pkg_commands["commands"]
  svc_commands["ctx.commands<br/>Human command registry"]
  pkg_session_projection["session-projection"]
  svc_sessionProjections["ctx.sessionProjections<br/>Session projection units"]
  pkg_session_projection_cache["session-projection-cache"]
  svc_sessionProjectionCache["ctx.sessionProjectionCache<br/>Persisted projection cache"]
  pkg_skill["skill"]
  svc_skills["ctx.skills<br/>Skill provider registry"]
  pkg_sandbox_windows_acl["sandbox-windows-acl"]
  pkg_skill_badge["skill-badge"]
  pkg_skill_filesystem["skill-filesystem"]
  pkg_skill_office["skill-office"]
  svc_agents["ctx.agents<br/>Agent service"]
  pkg_acp["acp"]
  svc_agentDefaultModel["ctx.agentDefaultModel<br/>Default Agent model selection"]
  pkg_headless["headless"]
  svc_agentLoop["ctx.agentLoop<br/>Concrete loop driver"]
  pkg_base["base"]
  pkg_sdk_minimal["sdk-minimal"]
  pkg_schedule["schedule"]
  svc_schedule["ctx.schedule<br/>Host scheduled messages"]
  svc_scheduleDispatch["ctx.scheduleDispatch<br/>Recurring dispatch to local consumers"]
  pkg_experimental_duty["experimental-duty"]
  pkg_goal["goal"]
  svc_goals["ctx.goals<br/>Same-session goal domain"]
  pkg_remote_helper["remote-helper"]
  svc_remoteHelper["ctx.remoteHelper<br/>Remote-helper connection and transport registry"]
  pkg_fs_remote_helper["fs-remote-helper"]
  pkg_subprocess_remote_helper["subprocess-remote-helper"]
  pkg_sandbox_remote_helper["sandbox-remote-helper"]
  pkg_environment["environment"]
  svc_environments["ctx.environments<br/>Agent environment lifecycle"]
  pkg_environment_apple_container["environment-apple-container"]
  pkg_environment_docker["environment-docker"]
  pkg_environment_ssh["environment-ssh"]
  svc_environmentBindings["ctx.environmentBindings<br/>Agent environment binding"]
  pkg_experimental_tool_environment["experimental-tool-environment"]
  pkg_client_ui_environment_view["client-ui-environment-view"]
  svc_environmentView["ctx.environmentView<br/>Environment view and takeover stream"]
  svc_environmentTakeover["ctx.environmentTakeover<br/>Human takeover of an Agent environment"]
  pkg_environment_images["environment-images"]
  svc_environmentImages["ctx.environmentImages<br/>Environment image catalog"]
  pkg_capability_catalog["capability-catalog"]
  svc_capabilities["ctx.capabilities<br/>Capability catalog index"]
  svc_capabilityInstalls["ctx.capabilityInstalls<br/>Capability install service"]
  pkg_render["render"]
  svc_render["ctx.render<br/>Environment render service"]
  pkg_channels["channels"]
  svc_channels["ctx.channels<br/>External chat channels"]
  pkg_connectors["connectors"]
  svc_connectors["ctx.connectors<br/>Mail and calendar connectors"]
  svc_imapCaldavTransports["ctx.imapCaldavTransports<br/>IMAP, SMTP and CalDAV transports"]
  pkg_evidence["evidence"]
  svc_evidence["ctx.evidence<br/>Evidence ledger"]
  pkg_tool_present["tool-present"]
  svc_claimReports["ctx.claimReports<br/>Claim reports for presented deliveries"]
  pkg_experimental_evidence["experimental-evidence"]
  svc_evidenceRerunner["ctx.evidenceRerunner<br/>Experiment run rerunner"]
  svc_evidenceComparator["ctx.evidenceComparator<br/>Evidence excerpt comparator"]
  pkg_scholar["scholar"]
  svc_scholar["ctx.scholar<br/>Scholar service"]
  svc_literature["ctx.literature<br/>Literature funnel"]
  pkg_heartbeat["heartbeat"]
  svc_heartbeat["ctx.heartbeat<br/>Resident heartbeat"]
  pkg_pack_life["pack-life"]
  svc_billsLedger["ctx.billsLedger<br/>Bills ledger"]
  svc_packLife["ctx.packLife<br/>Daily-life pack templates and trial"]
  pkg_deep_research["deep-research"]
  svc_deepResearch["ctx.deepResearch<br/>Deep research workflow"]
  pkg_evolve["evolve"]
  svc_evolve["ctx.evolve<br/>Evaluator-guided evolution engine"]
  pkg_harness_learning["harness-learning"]
  svc_harnessLearning["ctx.harnessLearning<br/>Gated harness learning"]
  pkg_research_loop["research-loop"]
  svc_researchLoop["ctx.researchLoop<br/>Research campaign loop"]
  pkg_pack_ai_research["pack-ai-research"]
  svc_aiResearchPack["ctx.aiResearchPack<br/>AI research domain pack"]
  pkg_pack_algorithms["pack-algorithms"]
  svc_algorithmsPack["ctx.algorithmsPack<br/>Algorithms domain pack"]
  pkg_pack_build["pack-build"]
  svc_buildPack["ctx.buildPack<br/>Build domain pack"]
  pkg_pack_finance["pack-finance"]
  svc_financeMarketData["ctx.financeMarketData<br/>Finance point-in-time market data"]
  svc_financePack["ctx.financePack<br/>Finance domain pack"]
  pkg_pack_hardware["pack-hardware"]
  svc_hardwarePack["ctx.hardwarePack<br/>Hardware domain pack"]
  pkg_pack_science["pack-science"]
  svc_scienceConnectors["ctx.scienceConnectors<br/>Science domain pack connectors"]
  pkg_pack_systems["pack-systems"]
  svc_systemsPack["ctx.systemsPack<br/>Systems domain pack"]
  svc_commerceGuard["ctx.commerceGuard<br/>Commerce guard"]
  pkg_user_model["user-model"]
  svc_userModel["ctx.userModel<br/>User model"]
  pkg_intervention["intervention"]
  svc_intervention["ctx.intervention<br/>Intervention policy"]
  pkg_verify["verify"]
  svc_verifiers["ctx.verifiers<br/>Verifier registry"]
  pkg_bench["bench"]
  svc_bench["ctx.bench<br/>Benchmark runner"]
  pkg_mcp_apps_host["mcp-apps-host"]
  svc_mcpApps["ctx.mcpApps<br/>MCP Apps host"]
  svc_mcpPlacement["ctx.mcpPlacement<br/>MCP server placement"]
  pkg_mcp_environment["mcp-environment"]
  pkg_media["media"]
  svc_media["ctx.media<br/>Media generation"]
  pkg_environment_egress["environment-egress"]
  svc_egress["ctx.egress<br/>Environment credential gateway and SNI/DNS egress proxy"]
  pkg_ssh["ssh"]
  svc_ssh["ctx.ssh<br/>POSIX SSH connection owner"]
  pkg_subprocess["subprocess"]
  svc_subprocess["ctx.subprocess<br/>Subprocess seam"]
  pkg_subprocess_local["subprocess-local"]
  pkg_bash_local["bash-local"]
  pkg_bash_sandbox["bash-sandbox"]
  pkg_terminal_bash["terminal-bash"]
  pkg_lsp_stdio["lsp-stdio"]
  pkg_subagent_acp["subagent-acp"]
  pkg_subagent_codex["subagent-codex"]
  pkg_subagent_claude_code["subagent-claude-code"]
  pkg_shell["shell"]
  svc_shell["ctx.shell<br/>Bash executor seam"]
  pkg_pwsh_local["pwsh-local"]
  pkg_shell_env["shell-env"]
  svc_shellEnv["ctx.shellEnv<br/>Managed bash environment registry"]
  pkg_terminal["terminal"]
  svc_terminals["ctx.terminals<br/>Persistent PTY session registry"]
  pkg_sandbox["sandbox"]
  svc_sandbox["ctx.sandbox<br/>Process-sandbox seam"]
  pkg_sandbox_local["sandbox-local"]
  pkg_sandbox_policy["sandbox-policy"]
  svc_sandboxPolicy["ctx.sandboxPolicy<br/>Sandbox policy home"]
  pkg_fs_sandbox["fs-sandbox"]
  pkg_user_approval["user-approval"]
  svc_approval["ctx.approval<br/>Approval seam"]
  pkg_permission_presets["permission-presets"]
  svc_permissionPresets["ctx.permissionPresets<br/>Permission presets"]
  pkg_ptc_runtime["ptc-runtime"]
  svc_ptcRuntime["ctx.ptcRuntime<br/>PTC execution seam"]
  pkg_ptc_runtime_node["ptc-runtime-node"]
  pkg_experimental_ptc_runtime_python["experimental-ptc-runtime-python"]
  pkg_workflow_ptc["workflow-ptc"]
  pkg_fs["fs"]
  svc_fs["ctx.fs<br/>Filesystem provider seam"]
  pkg_fs_local["fs-local"]
  pkg_fs_observation_policy["fs-observation-policy"]
  pkg_compaction["compaction"]
  svc_compaction["ctx.compaction<br/>Compaction seam"]
  svc_subagents["ctx.subagents<br/>Subagent provider and continuation service"]
  pkg_subagent_spawn_in_process["subagent-spawn-in-process"]
  pkg_subagent_fork_in_process["subagent-fork-in-process"]
  pkg_subagent_orsus_sdk["subagent-orsus-sdk"]
  pkg_tool_subagent_control["tool-subagent-control"]
  pkg_tool_ralph["tool-ralph"]
  pkg_experimental_speech_to_text["experimental-speech-to-text"]
  svc_speechToText["ctx.speechToText<br/>Experimental speech recognition providers"]
  pkg_experimental_speech_to_text_sensevoice["experimental-speech-to-text-sensevoice"]
  pkg_experimental_agent_team["experimental-agent-team"]
  svc_agentTeams["ctx.agentTeams<br/>Agent Teams coordination domain"]
  pkg_experimental_tool_agent_team["experimental-tool-agent-team"]
  pkg_experimental_memory["experimental-memory"]
  svc_memory["ctx.memory<br/>Resident memory service"]
  pkg_experimental_memory_embedded["experimental-memory-embedded"]
  pkg_experimental_tool_memory["experimental-tool-memory"]
  svc_memoryExtractionEvidence["ctx.memoryExtractionEvidence<br/>Extraction evidence verification"]
  pkg_experimental_resident["experimental-resident"]
  pkg_experimental_claude_code_mods["experimental-claude-code-mods"]
  svc_claudeCodeMods["ctx.claudeCodeMods<br/>Claude Code mods bridge"]
  pkg_inspector["inspector"]
  svc_inspector["ctx.inspector<br/>Cross-realm runtime inspection"]
  pkg_jobs["jobs"]
  svc_jobs["ctx.jobs<br/>Background job registry"]
  pkg_jobs_local["jobs-local"]
  pkg_tool_jobs["tool-jobs"]
  pkg_web["web"]
  svc_web["ctx.web<br/>Web access provider registry"]
  pkg_web_search_exa["web-search-exa"]
  pkg_web_search_perplexity["web-search-perplexity"]
  pkg_web_search_orsus["web-search-orsus"]
  pkg_web_search_searxng["web-search-searxng"]
  pkg_web_orsus_api["web-orsus-api"]
  pkg_web_fetch_http["web-fetch-http"]
  pkg_spill["spill"]
  svc_spillStore["ctx.spillStore<br/>Spill storage seam"]
  pkg_spill_local["spill-local"]
  pkg_spill_policy["spill-policy"]
  pkg_host_directory_picker["host-directory-picker"]
  svc_directoryPicker["ctx.directoryPicker<br/>Workspace-directory picking seam"]
  pkg_host_directory_picker_native["host-directory-picker-native"]
  pkg_host_directory_picker_browse["host-directory-picker-browse"]
  pkg_host_webserver["host-webserver"]
  svc_webServer["ctx.webServer<br/>HTTP route registration"]
  pkg_client_modules["client-modules"]
  pkg_web_app["web-app"]
  svc_webApp["ctx.webApp<br/>Served Web GUI"]
  pkg_harness_dev_context["harness-dev-context"]
  svc_clientModules["ctx.clientModules<br/>Client plugin graph host"]
  pkg_client_hmr["client-hmr"]
  pkg_workflow["workflow"]
  svc_workflowEngine["ctx.workflowEngine<br/>Workflow script engine"]
  pkg_tool_workflow["tool-workflow"]
  pkg_webhook["webhook"]
  svc_webhookRuntime["ctx.webhookRuntime<br/>Webhook rule runtime"]
  pkg_webhook_github["webhook-github"]
  svc_residentCharters["ctx.residentCharters<br/>Resident charter proposal service"]
  pkg_experimental_tool_resident["experimental-tool-resident"]
  svc_residentMemory["ctx.residentMemory<br/>Resident memory request service"]
  svc_residents["ctx.residents<br/>Resident agent registry"]
  svc_residentBindings["ctx.residentBindings<br/>Resident Session ownership"]
  pkg_experimental_human_inbox["experimental-human-inbox"]
  svc_residentTriage["ctx.residentTriage<br/>Restricted resident triage Sessions"]
  svc_residentMaintenance["ctx.residentMaintenance<br/>Resident maintenance admission"]
  svc_duties["ctx.duties<br/>Duty admission service"]
  pkg_experimental_agent_bus["experimental-agent-bus"]
  svc_agentBus["ctx.agentBus<br/>Agent envelope bus"]
  pkg_experimental_tool_agent_bus["experimental-tool-agent-bus"]
  pkg_experimental_space_chat["experimental-space-chat"]
  svc_spaceChat["ctx.spaceChat<br/>Space chat channels"]
  pkg_experimental_budget["experimental-budget"]
  svc_budget["ctx.budget<br/>Budget ledger"]
  pkg_experimental_watchdog["experimental-watchdog"]
  svc_watchdog["ctx.watchdog<br/>Watchdog control service"]
  svc_humanInbox["ctx.humanInbox<br/>Human inbox service"]
  pkg_experimental_workspace_domain["experimental-workspace-domain"]
  svc_workspaceDomain["ctx.workspaceDomain<br/>Workspace domain"]
  pkg_experimental_client_workspace_store["experimental-client-workspace-store"]
  svc_workspaceComms["ctx.workspaceComms<br/>Workspace communication"]
  svc_workspace["ctx.workspace<br/>Workspace Remote controller"]
  pkg_experimental_org["experimental-org"]
  svc_org["ctx.org<br/>Organization registry"]
  pkg_experimental_workforce["experimental-workforce"]
  svc_workforce["ctx.workforce<br/>Resident lifecycle"]
  svc_workforceAdmission["ctx.workforceAdmission<br/>Workforce admission"]
  svc_workforceProbation["ctx.workforceProbation<br/>Probation runs"]
  svc_workforceCredentialGrants["ctx.workforceCredentialGrants<br/>Resident credential grants"]
  svc_residentRevocation["ctx.residentRevocation<br/>Resident access removal"]
  pkg_experimental_automations["experimental-automations"]
  svc_automations["ctx.automations<br/>Automation engine"]
  pkg_experimental_integrations["experimental-integrations"]
  svc_integrations["ctx.integrations<br/>Connected apps"]
  pkg_experimental_code_review["experimental-code-review"]
  svc_codeReview["ctx.codeReview<br/>Code review sources"]
  svc_codeReviewController["ctx.codeReviewController<br/>Code review Remote controller"]
  pkg_client_ui_code_review["client-ui-code-review"]
  pkg_experimental_objectives["experimental-objectives"]
  svc_objectives["ctx.objectives<br/>Objective tree service"]
  pkg_experimental_space_peer_auth["experimental-space-peer-auth"]
  svc_spaceMemberSearch["ctx.spaceMemberSearch<br/>Space member search"]
  svc_autonomyCaps["ctx.autonomyCaps<br/>Autonomy ceiling controls"]
  svc_residentControls["ctx.residentControls<br/>Resident thread controls"]
  svc_autonomy["ctx.autonomy<br/>Resident tool authorization"]
  pkg_experimental_taint["experimental-taint"]
  svc_taint["ctx.taint<br/>Session taint and sink gate"]
  svc_residentToolPolicy["ctx.residentToolPolicy<br/>Resident tool policy seat"]
  pkg_lsp["lsp"]
  svc_lsp["ctx.lsp<br/>Language-server navigation seam"]
  pkg_tool_lsp["tool-lsp"]
  pkg_cordis_host_runner["cordis-host-runner"]
  svc_dynamicCordisRunner["ctx.dynamicCordisRunner<br/>Dynamic Cordis package host runner"]
  svc_cordisInspect["ctx.cordisInspect<br/>Dynamic Cordis inspect registry"]
  svc_spaceRoot["ctx.spaceRoot<br/>Space filesystem root registry"]
  pkg_experimental_workspace_knowledge["experimental-workspace-knowledge"]
  pkg_experimental_workspace_work["experimental-workspace-work"]
  pkg_entity_ref["entity-ref"]
  svc_entityRefs["ctx.entityRefs<br/>Entity reference URI registry"]
  svc_executionEnvelope["ctx.executionEnvelope<br/>Execution envelope resolver"]
  pkg_experimental_client_ui_session_workbench["experimental-client-ui-session-workbench"]
  svc_sessionSnapshots["ctx.sessionSnapshots<br/>Session workspace snapshots"]
  pkg_agent --> svc_agents
  pkg_agent_default_model --> svc_agentDefaultModel
  pkg_agent_loop --> svc_agentLoop
  pkg_agent_preset_registry --> svc_agentPresets
  pkg_api_gateway --> svc_typertGateway
  pkg_api_job_controller --> svc_jobController
  pkg_api_remote_access --> svc_remoteAccess
  pkg_api_session_controller --> svc_sessionController
  pkg_api_session_controller --> svc_sessionFileReferences
  pkg_api_session_controller --> svc_sessionSkillCatalog
  pkg_api_settings_controller --> svc_credentialsController
  pkg_api_settings_controller --> svc_mcpController
  pkg_api_settings_controller --> svc_memberPreferencesController
  pkg_api_settings_controller --> svc_pluginConfigController
  pkg_api_settings_controller --> svc_settingsController
  pkg_api_settings_controller --> svc_skillFoldersController
  pkg_api_space_controller --> svc_nativeProjectRuns
  pkg_api_space_controller --> svc_nativeReviews
  pkg_api_space_controller --> svc_spaceController
  pkg_api_space_controller --> svc_teamController
  pkg_api_terminal_controller --> svc_terminalController
  pkg_api_workspace_controller --> svc_directoryPickerController
  pkg_api_workspace_controller --> svc_workspaceController
  pkg_api_workspace_files --> svc_workspaceFiles
  pkg_app_boot --> svc_profileContext
  pkg_attachment --> svc_attachments
  pkg_attachment_local --> svc_attachments
  pkg_authorization --> svc_authorization
  pkg_bash_local --> svc_shell
  pkg_bash_sandbox --> svc_shell
  pkg_bench --> svc_bench
  pkg_browser_use --> svc_browserUse
  pkg_capability_catalog --> svc_capabilities
  pkg_capability_catalog --> svc_capabilityInstalls
  pkg_channels --> svc_channels
  pkg_client_connection --> svc_connection
  pkg_client_file_upload --> svc_fileUploads
  pkg_client_locale --> svc_interfaceLanguage
  pkg_client_modules --> svc_clientModules
  pkg_client_product_analytics --> svc_productAnalytics
  pkg_client_ui_environment_view --> svc_environmentTakeover
  pkg_client_ui_environment_view --> svc_environmentView
  pkg_client_ui_plugin_manager --> svc_pluginRegistryProbe
  pkg_command_feedback --> svc_sessionFeedback
  pkg_commands --> svc_commands
  pkg_compaction --> svc_compaction
  pkg_compaction_basic --> svc_compaction
  pkg_compaction_tool_result_pruner --> svc_toolResultPruner
  pkg_computer_use --> svc_computerUse
  pkg_config_editor --> svc_configEditor
  pkg_connectors --> svc_connectors
  pkg_connectors --> svc_imapCaldavTransports
  pkg_cordis_host_runner --> svc_cordisInspect
  pkg_cordis_host_runner --> svc_dynamicCordisRunner
  pkg_credentials --> svc_credentials
  pkg_credentials_local --> svc_credentials
  pkg_cua --> svc_cuaRouter
  pkg_cua --> svc_cuaSkillStore
  pkg_data_files --> svc_dataTree
  pkg_data_sources --> svc_dataTree
  pkg_data_tree --> svc_dataTree
  pkg_deep_research --> svc_deepResearch
  pkg_desktop_host --> svc_desktopFeedProvider
  pkg_entity_ref --> svc_entityRefs
  pkg_environment --> svc_environmentBindings
  pkg_environment --> svc_environments
  pkg_environment_apple_container --> svc_environments
  pkg_environment_docker --> svc_environments
  pkg_environment_egress --> svc_egress
  pkg_environment_images --> svc_environmentImages
  pkg_environment_ssh --> svc_environments
  pkg_evidence --> svc_evidence
  pkg_evidence --> svc_evidenceComparator
  pkg_evidence --> svc_evidenceRerunner
  pkg_evolve --> svc_evolve
  pkg_experimental_agent_bus --> svc_agentBus
  pkg_experimental_agent_team --> svc_agentTeams
  pkg_experimental_api_messages --> svc_messageController
  pkg_experimental_api_speech_to_text --> svc_speechController
  pkg_experimental_auto_review --> svc_autoReview
  pkg_experimental_automations --> svc_automations
  pkg_experimental_autonomy --> svc_autonomy
  pkg_experimental_autonomy --> svc_autonomyAllowanceController
  pkg_experimental_autonomy --> svc_autonomyAllowances
  pkg_experimental_autonomy --> svc_autonomyCaps
  pkg_experimental_browser_use_chrome_devtools_mcp --> svc_browserUse
  pkg_experimental_browser_use_electron_tab --> svc_agentBrowserTabs
  pkg_experimental_browser_use_env --> svc_browserEnvironment
  pkg_experimental_browser_use_playwright_mcp --> svc_browserUse
  pkg_experimental_browser_use_stagehand_native --> svc_browserUse
  pkg_experimental_budget --> svc_budget
  pkg_experimental_claude_code_mods --> svc_claudeCodeMods
  pkg_experimental_client_ui_cot_translation --> svc_cotTranslation
  pkg_experimental_client_ui_knowledge --> svc_knowledgePage
  pkg_experimental_client_ui_session_workbench --> svc_sessionSnapshots
  pkg_experimental_code_review --> svc_codeReview
  pkg_experimental_code_review --> svc_codeReviewController
  pkg_experimental_computer_use_cua_driver_mcp --> svc_computerUse
  pkg_experimental_computer_use_cua_driver_native --> svc_computerUse
  pkg_experimental_computer_use_env --> svc_computerEnvironmentThumbnails
  pkg_experimental_computer_use_env --> svc_computerUse
  pkg_experimental_computer_use_host_screen --> svc_hostScreen
  pkg_experimental_duty --> svc_duties
  pkg_experimental_environment_docker --> svc_containerRuntime
  pkg_experimental_environment_ssh --> svc_sshProfiles
  pkg_experimental_evidence --> svc_claimReports
  pkg_experimental_human_inbox --> svc_humanInbox
  pkg_experimental_integrations --> svc_integrations
  pkg_experimental_memory --> svc_memory
  pkg_experimental_memory --> svc_memoryExtractionEvidence
  pkg_experimental_memory_embedded --> svc_memory
  pkg_experimental_memory_embedded --> svc_memoryExtractionEvidence
  pkg_experimental_messages --> svc_wechatFeedOnboarding
  pkg_experimental_messages --> svc_wechatMessageFeedProvider
  pkg_experimental_objectives --> svc_objectives
  pkg_experimental_org --> svc_org
  pkg_experimental_ptc_runtime_python --> svc_ptcRuntime
  pkg_experimental_resident --> svc_residentBindings
  pkg_experimental_resident --> svc_residentCharters
  pkg_experimental_resident --> svc_residentControls
  pkg_experimental_resident --> svc_residentMaintenance
  pkg_experimental_resident --> svc_residentMemory
  pkg_experimental_resident --> svc_residentToolPolicy
  pkg_experimental_resident --> svc_residentTriage
  pkg_experimental_resident --> svc_residents
  pkg_experimental_resident_profile_controller --> svc_agentLifecycle
  pkg_experimental_resident_profile_controller --> svc_agentManagement
  pkg_experimental_resident_profile_controller --> svc_agentStates
  pkg_experimental_screen_session --> svc_screenSession
  pkg_experimental_space_chat --> svc_spaceChat
  pkg_experimental_space_peer_auth --> svc_spaceMemberSearch
  pkg_experimental_speech_to_text --> svc_speechToText
  pkg_experimental_speech_to_text_sensevoice --> svc_speechToText
  pkg_experimental_taint --> svc_taint
  pkg_experimental_translator --> svc_translator
  pkg_experimental_watchdog --> svc_watchdog
  pkg_experimental_workforce --> svc_residentRevocation
  pkg_experimental_workforce --> svc_workforce
  pkg_experimental_workforce --> svc_workforceAdmission
  pkg_experimental_workforce --> svc_workforceCredentialGrants
  pkg_experimental_workforce --> svc_workforceProbation
  pkg_experimental_workspace_comms --> svc_swarmHistory
  pkg_experimental_workspace_comms --> svc_workspaceComms
  pkg_experimental_workspace_domain --> svc_executionEnvelope
  pkg_experimental_workspace_domain --> svc_workspace
  pkg_experimental_workspace_domain --> svc_workspaceDomain
  pkg_experimental_worktree --> svc_worktrees
  pkg_feed_collector --> svc_desktopFeedProvider
  pkg_feed_collector --> svc_feedController
  pkg_feed_collector --> svc_wechatFeedOnboarding
  pkg_feed_collector --> svc_wechatMessageFeedProvider
  pkg_file_reference --> svc_fileReferences
  pkg_file_reference_local --> svc_fileReferences
  pkg_fs --> svc_fs
  pkg_fs_local --> svc_fs
  pkg_fs_remote_helper --> svc_fs
  pkg_fs_sandbox --> svc_fs
  pkg_goal --> svc_goals
  pkg_harness_learning --> svc_harnessLearning
  pkg_heartbeat --> svc_heartbeat
  pkg_hmr --> svc_hmr
  pkg_host_directory_picker --> svc_directoryPicker
  pkg_host_directory_picker_browse --> svc_directoryPicker
  pkg_host_directory_picker_native --> svc_directoryPicker
  pkg_host_product_telemetry_otel --> svc_productTelemetry
  pkg_host_webserver --> svc_webServer
  pkg_inspector --> svc_inspector
  pkg_intervention --> svc_intervention
  pkg_jobs --> svc_jobs
  pkg_jobs_local --> svc_jobs
  pkg_llm --> svc_llm
  pkg_llm_orsus --> svc_llm
  pkg_llm_pi_ai --> svc_llm
  pkg_llm_replay --> svc_llm
  pkg_lsp --> svc_lsp
  pkg_lsp_stdio --> svc_lsp
  pkg_mcp_apps_host --> svc_mcpApps
  pkg_mcp_client --> svc_mcpPlacement
  pkg_mcp_client --> svc_mcpResources
  pkg_mcp_environment --> svc_mcpPlacement
  pkg_mcp_resources --> svc_mcpResources
  pkg_media --> svc_media
  pkg_member_preferences --> svc_memberPreferences
  pkg_message_feedback --> svc_messageFeedback
  pkg_office_to_pdf --> svc_officeToPdf
  pkg_orsus_account --> svc_orsusAccount
  pkg_orsus_account_platform --> svc_orsusAccount
  pkg_orsus_llm_api_extensions --> svc_orsusLlmApiExtensions
  pkg_otel --> svc_otel
  pkg_pack_ai_research --> svc_aiResearchPack
  pkg_pack_algorithms --> svc_algorithmsPack
  pkg_pack_build --> svc_buildPack
  pkg_pack_finance --> svc_financeMarketData
  pkg_pack_finance --> svc_financePack
  pkg_pack_hardware --> svc_hardwarePack
  pkg_pack_life --> svc_billsLedger
  pkg_pack_life --> svc_commerceGuard
  pkg_pack_life --> svc_packLife
  pkg_pack_science --> svc_scienceConnectors
  pkg_pack_systems --> svc_systemsPack
  pkg_permission_presets --> svc_permissionPresets
  pkg_plan_mode --> svc_planMode
  pkg_plugin_manager --> svc_pluginManager
  pkg_plugin_market --> svc_pluginMarket
  pkg_plugin_package_inventory_orsus --> svc_orsusLlmApiExtensions
  pkg_project_graph --> svc_projectGraph
  pkg_ptc_runtime --> svc_ptcRuntime
  pkg_ptc_runtime_node --> svc_ptcRuntime
  pkg_pwsh_local --> svc_shell
  pkg_remote_helper --> svc_remoteHelper
  pkg_render --> svc_render
  pkg_research_loop --> svc_researchLoop
  pkg_sandbox --> svc_sandbox
  pkg_sandbox_local --> svc_sandbox
  pkg_sandbox_policy --> svc_sandboxPolicy
  pkg_sandbox_remote_helper --> svc_sandbox
  pkg_sandbox_windows_acl --> svc_skills
  pkg_schedule --> svc_schedule
  pkg_schedule --> svc_scheduleDispatch
  pkg_scholar --> svc_literature
  pkg_scholar --> svc_scholar
  pkg_session --> svc_sessions
  pkg_session_log_orsus --> svc_orsusLlmApiExtensions
  pkg_session_persistence --> svc_sessionPersistence
  pkg_session_persistence_jsonl --> svc_sessionPersistence
  pkg_session_projection --> svc_sessionProjections
  pkg_session_projection_cache --> svc_sessionProjectionCache
  pkg_session_query --> svc_sessionQuery
  pkg_session_query_sqlite --> svc_sessionQuery
  pkg_session_reference --> svc_sessionReferenceResolver
  pkg_session_telemetry --> svc_sessionTelemetry
  pkg_session_telemetry_otel --> svc_sessionTelemetry
  pkg_session_title --> svc_sessionTitle
  pkg_session_title_all_prompts_llm --> svc_sessionTitle
  pkg_session_title_first_prompt_llm --> svc_sessionTitle
  pkg_settings --> svc_settings
  pkg_shell --> svc_shell
  pkg_shell_env --> svc_shellEnv
  pkg_skill --> svc_skills
  pkg_skill_badge --> svc_skills
  pkg_skill_filesystem --> svc_skills
  pkg_skill_office --> svc_skills
  pkg_space --> svc_spaceRegistry
  pkg_space --> svc_spaceRoot
  pkg_spill --> svc_spillStore
  pkg_spill_local --> svc_spillStore
  pkg_ssh --> svc_ssh
  pkg_storage --> svc_storage
  pkg_storage_domain --> svc_storageDomain
  pkg_storage_json --> svc_storage
  pkg_storage_sqlite --> svc_storage
  pkg_subagent --> svc_harnessFleet
  pkg_subagent --> svc_harnessRegistry
  pkg_subagent --> svc_harnessScheduler
  pkg_subagent --> svc_subagents
  pkg_subagent_acp --> svc_subagents
  pkg_subagent_claude_code --> svc_subagents
  pkg_subagent_codex --> svc_subagents
  pkg_subagent_fork_in_process --> svc_subagents
  pkg_subagent_orsus_sdk --> svc_subagents
  pkg_subagent_spawn_in_process --> svc_subagents
  pkg_subprocess --> svc_subprocess
  pkg_subprocess_local --> svc_subprocess
  pkg_subprocess_remote_helper --> svc_subprocess
  pkg_system_prompt --> svc_systemPrompt
  pkg_terminal --> svc_terminals
  pkg_terminal_bash --> svc_terminals
  pkg_token_meter --> svc_tokenMeter
  pkg_tool_present --> svc_claimReports
  pkg_tool_subagent --> svc_subagentModelSelection
  pkg_tools --> svc_tools
  pkg_typert_registry --> svc_typert
  pkg_user_approval --> svc_approval
  pkg_user_model --> svc_userModel
  pkg_user_questions --> svc_userQuestions
  pkg_verify --> svc_verifiers
  pkg_web --> svc_web
  pkg_web_app --> svc_webApp
  pkg_web_fetch_http --> svc_web
  pkg_web_orsus_api --> svc_web
  pkg_web_search_exa --> svc_web
  pkg_web_search_orsus --> svc_web
  pkg_web_search_perplexity --> svc_web
  pkg_web_search_searxng --> svc_web
  pkg_webhook --> svc_webhookRuntime
  pkg_workflow --> svc_workflowEngine
  pkg_workflow_ptc --> svc_workflowEngine
  pkg_working_directory --> svc_workingDirectory
  pkg_workspace --> svc_workspaceRegistry
  pkg_workspace_changes --> svc_workspaceChanges
  pkg_workspace_tools --> svc_orsusTools
  svc_agentBus --> pkg_experimental_tool_agent_bus
  svc_agentDefaultModel --> pkg_api_session_controller
  svc_agentDefaultModel --> pkg_headless
  svc_agentLoop --> pkg_base
  svc_agentLoop --> pkg_sdk_minimal
  svc_agentTeams --> pkg_experimental_tool_agent_team
  svc_agents --> pkg_acp
  svc_agents --> pkg_agent_loop
  svc_agents --> pkg_subagent
  svc_approval --> pkg_acp
  svc_approval --> pkg_tool_bash
  svc_approval --> pkg_tools
  svc_attachments --> pkg_api_session_controller
  svc_attachments --> pkg_llm_orsus
  svc_attachments --> pkg_llm_pi_ai
  svc_attachments --> pkg_tool_fs
  svc_authorization --> pkg_llm_pi_ai
  svc_autonomyCaps --> pkg_experimental_watchdog
  svc_browserUse --> pkg_experimental_browser_use_chrome_devtools_mcp
  svc_browserUse --> pkg_experimental_browser_use_playwright_mcp
  svc_browserUse --> pkg_experimental_browser_use_stagehand_native
  svc_claimReports --> pkg_tool_present
  svc_clientModules --> pkg_client_hmr
  svc_codeReviewController --> pkg_client_ui_code_review
  svc_compaction --> pkg_compaction_basic
  svc_computerUse --> pkg_experimental_computer_use_cua_driver_mcp
  svc_computerUse --> pkg_experimental_computer_use_cua_driver_native
  svc_computerUse --> pkg_experimental_computer_use_env
  svc_configEditor --> pkg_agent_default_model
  svc_configEditor --> pkg_settings
  svc_connection --> pkg_api_gateway
  svc_connection --> pkg_host_frontend_static
  svc_cordisInspect --> pkg_tool_cordis
  svc_credentials --> pkg_api_settings_controller
  svc_credentials --> pkg_experimental_environment_egress
  svc_credentials --> pkg_llm_orsus
  svc_credentials --> pkg_llm_pi_ai
  svc_dataTree --> pkg_api_space_controller
  svc_dataTree --> pkg_workspace_tools
  svc_desktopFeedProvider --> pkg_feed_collector
  svc_directoryPicker --> pkg_api_workspace_controller
  svc_dynamicCordisRunner --> pkg_tool_cordis
  svc_entityRefs --> pkg_experimental_workspace_domain
  svc_environmentBindings --> pkg_experimental_tool_environment
  svc_evidenceComparator --> pkg_experimental_evidence
  svc_evidenceRerunner --> pkg_experimental_evidence
  svc_executionEnvelope --> pkg_experimental_workspace_domain
  svc_executionEnvelope --> pkg_experimental_workspace_work
  svc_feedController --> pkg_client_ui_feed
  svc_fileReferences --> pkg_api_session_controller
  svc_fileUploads --> pkg_api_session_controller
  svc_fs --> pkg_tool_fs
  svc_hmr --> pkg_app_boot
  svc_jobs --> pkg_api_job_controller
  svc_jobs --> pkg_tool_bash
  svc_jobs --> pkg_tool_jobs
  svc_jobs --> pkg_tool_pwsh
  svc_jobs --> pkg_tool_terminal
  svc_llm --> pkg_agent_loop
  svc_llm --> pkg_compaction_basic
  svc_lsp --> pkg_tool_lsp
  svc_mcpResources --> pkg_mcp_resources
  svc_memory --> pkg_experimental_tool_memory
  svc_memoryExtractionEvidence --> pkg_experimental_resident
  svc_messageController --> pkg_experimental_client_ui_customize
  svc_nativeProjectRuns --> pkg_api_space_controller
  svc_nativeReviews --> pkg_api_space_controller
  svc_officeToPdf --> pkg_client_ui_sidebar_documentpreview
  svc_org --> pkg_experimental_agent_bus
  svc_orsusAccount --> pkg_api_account_controller
  svc_orsusAccount --> pkg_llm_orsus
  svc_orsusLlmApiExtensions --> pkg_llm_orsus
  svc_orsusTools --> pkg_api_space_controller
  svc_otel --> pkg_host_product_telemetry_otel
  svc_otel --> pkg_session_telemetry_otel
  svc_pluginManager --> pkg_plugin_manager
  svc_pluginMarket --> pkg_plugin_market
  svc_pluginRegistryProbe --> pkg_client_ui_plugin_manager
  svc_profileContext --> pkg_plugin_manager
  svc_projectGraph --> pkg_api_space_controller
  svc_projectGraph --> pkg_workspace_tools
  svc_ptcRuntime --> pkg_tools
  svc_ptcRuntime --> pkg_workflow_ptc
  svc_remoteAccess --> pkg_api_gateway
  svc_remoteAccess --> pkg_api_session_controller
  svc_remoteAccess --> pkg_api_workspace_controller
  svc_remoteHelper --> pkg_fs_remote_helper
  svc_remoteHelper --> pkg_sandbox_remote_helper
  svc_remoteHelper --> pkg_subprocess_remote_helper
  svc_residentBindings --> pkg_experimental_human_inbox
  svc_residentCharters --> pkg_experimental_tool_resident
  svc_residentControls --> pkg_experimental_watchdog
  svc_residentMaintenance --> pkg_experimental_memory_embedded
  svc_residentMemory --> pkg_experimental_tool_memory
  svc_residentToolPolicy --> pkg_experimental_autonomy
  svc_residentTriage --> pkg_experimental_duty
  svc_sandbox --> pkg_bash_sandbox
  svc_sandbox --> pkg_terminal_bash
  svc_sandboxPolicy --> pkg_bash_sandbox
  svc_sandboxPolicy --> pkg_fs_sandbox
  svc_sandboxPolicy --> pkg_terminal_bash
  svc_scheduleDispatch --> pkg_experimental_duty
  svc_sessionPersistence --> pkg_agent_loop
  svc_sessionPersistence --> pkg_hooks_claude_code
  svc_sessionPersistence --> pkg_hooks_codex
  svc_sessionPersistence --> pkg_message_feedback
  svc_sessionPersistence --> pkg_session_query
  svc_sessionPersistence --> pkg_session_query_sqlite
  svc_sessionPersistence --> pkg_tool_bash
  svc_sessionProjectionCache --> pkg_api_session_controller
  svc_sessionProjectionCache --> pkg_session_query
  svc_sessionProjectionCache --> pkg_session_reference
  svc_sessionProjections --> pkg_api_session_controller
  svc_sessionProjections --> pkg_session_title
  svc_sessionProjections --> pkg_tool_todo
  svc_sessionQuery --> pkg_session_reference
  svc_sessionQuery --> pkg_tool_session_query
  svc_sessionSnapshots --> pkg_experimental_workspace_comms
  svc_sessions --> pkg_agent
  svc_sessions --> pkg_agent_loop
  svc_sessions --> pkg_message_feedback
  svc_sessions --> pkg_session_persistence
  svc_sessions --> pkg_session_query
  svc_sessions --> pkg_session_query_sqlite
  svc_sessions --> pkg_subagent
  svc_settings --> pkg_api_settings_controller
  svc_shell --> pkg_hooks_claude_code
  svc_shell --> pkg_hooks_codex
  svc_shell --> pkg_tool_bash
  svc_shell --> pkg_tool_pwsh
  svc_shellEnv --> pkg_tool_bash
  svc_shellEnv --> pkg_tool_pwsh
  svc_skills --> pkg_tool_skill
  svc_spaceController --> pkg_client_ui_space
  svc_spaceRegistry --> pkg_api_space_controller
  svc_spaceRoot --> pkg_experimental_workspace_knowledge
  svc_spaceRoot --> pkg_experimental_workspace_work
  svc_speechToText --> pkg_experimental_api_speech_to_text
  svc_spillStore --> pkg_spill_policy
  svc_ssh --> pkg_fs_remote_helper
  svc_ssh --> pkg_sandbox_remote_helper
  svc_ssh --> pkg_subprocess_remote_helper
  svc_storage --> pkg_storage_domain
  svc_storageDomain --> pkg_experimental_environment_egress
  svc_storageDomain --> pkg_workspace
  svc_subagentModelSelection --> pkg_tool_subagent
  svc_subagents --> pkg_tool_ralph
  svc_subagents --> pkg_tool_subagent
  svc_subagents --> pkg_tool_subagent_control
  svc_subprocess --> pkg_bash_local
  svc_subprocess --> pkg_bash_sandbox
  svc_subprocess --> pkg_lsp_stdio
  svc_subprocess --> pkg_subagent_acp
  svc_subprocess --> pkg_subagent_claude_code
  svc_subprocess --> pkg_subagent_codex
  svc_subprocess --> pkg_terminal_bash
  svc_systemPrompt --> pkg_agent_loop
  svc_systemPrompt --> pkg_tool_fs
  svc_systemPrompt --> pkg_tool_terminal
  svc_systemPrompt --> pkg_tool_web
  svc_systemPrompt --> pkg_tools
  svc_teamController --> pkg_client_ui_space
  svc_terminals --> pkg_tool_terminal
  svc_tokenMeter --> pkg_compaction_basic
  svc_toolResultPruner --> pkg_compaction_basic
  svc_tools --> pkg_agent_loop
  svc_tools --> pkg_tool_ask_user
  svc_tools --> pkg_tool_bash
  svc_tools --> pkg_tool_cordis
  svc_tools --> pkg_tool_fs
  svc_tools --> pkg_tool_skill
  svc_tools --> pkg_tool_subagent
  svc_tools --> pkg_tool_terminal
  svc_tools --> pkg_tool_todo
  svc_tools --> pkg_tool_web
  svc_translator --> pkg_experimental_client_ui_cot_translation
  svc_typert --> pkg_api_gateway
  svc_typert --> pkg_typert_loader
  svc_userQuestions --> pkg_tool_ask_user
  svc_web --> pkg_tool_web
  svc_webApp --> pkg_harness_dev_context
  svc_webServer --> pkg_client_connection
  svc_webServer --> pkg_client_modules
  svc_webhookRuntime --> pkg_webhook_github
  svc_wechatFeedOnboarding --> pkg_feed_collector
  svc_wechatMessageFeedProvider --> pkg_feed_collector
  svc_workflowEngine --> pkg_tool_ralph
  svc_workflowEngine --> pkg_tool_workflow
  svc_workforce --> pkg_experimental_resident_profile_controller
  svc_workingDirectory --> pkg_sdk_jsonrpc_server
  svc_workingDirectory --> pkg_subagent
  svc_workingDirectory --> pkg_tool_bash
  svc_workingDirectory --> pkg_tool_fs
  svc_workingDirectory --> pkg_tool_pwsh
  svc_workingDirectory --> pkg_tool_working_directory
  svc_workspace --> pkg_experimental_client_workspace_store
  svc_workspaceComms --> pkg_experimental_client_workspace_store
  svc_workspaceDomain --> pkg_experimental_client_workspace_store
  svc_workspaceRegistry --> pkg_api_session_controller
  svc_workspaceRegistry --> pkg_api_workspace_controller
  svc_worktrees --> pkg_experimental_tool_worktree
  svc_fs -. event gate .-> pkg_fs_observation_policy
```

| ctx 键 | 角色 | 所属包 | 实现 | 直接消费方 | 配套插件 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| `ctx.agentBrowserTabs` | `service` | [`experimental-browser-use-electron-tab`](../packages/experimental/browser-use-electron-tab) | - | - | - | 管理托管在 Electron 壳内的隔离单 Agent 浏览器标签页。 |
| `ctx.autoReview` | `service` | [`experimental-auto-review`](../packages/experimental/auto-review) | - | - | - | 为自治门控评估带上下文的操作风险判定结果。 |
| `ctx.computerEnvironmentThumbnails` | `service` | [`experimental-computer-use-env`](../packages/experimental/computer-use-env) | - | - | - | 为活跃的 Agent 计算机环境发布降采样预览帧。 |
| `ctx.containerRuntime` | `service` | [`experimental-environment-docker`](../packages/experimental/environment-docker) | - | - | - | 管理隔离环境的容器生命周期、暂存与网络接入。 |
| `ctx.cuaRouter` | `service` | [`cua`](../packages/experimental/cua) | - | - | - | 在实时原生桌面与虚拟桌面后端之间路由计算机操作工具动作。 |
| `ctx.cuaSkillStore` | `service` | [`cua`](../packages/experimental/cua) | - | - | - | 存储并检索已录制的计算机操作交互流程。 |
| `ctx.harnessFleet` | `service` | [`subagent`](../packages/subagent/subagent) | - | - | - | 投影实时 harness 运行、审批、扇出分组与流式事件。 |
| `ctx.harnessRegistry` | `service` | [`subagent`](../packages/subagent/subagent) | - | - | - | 为委派子智能体注册自定义与动态 ACP 执行适配器。 |
| `ctx.harnessScheduler` | `service` | [`subagent`](../packages/subagent/subagent) | - | - | - | 调度、暂停、取消并仲裁扇出子智能体运行。 |
| `ctx.hostScreen` | `service` | [`experimental-computer-use-host-screen`](../packages/experimental/computer-use-host-screen) | - | - | - | 提供受权限门控的宿主桌面显示与输入访问。 |
| `ctx.screenSession` | `service` | [`experimental-screen-session`](../packages/experimental/screen-session) | - | - | - | 协调实时屏幕条接管、暂停、语音与审查会话。 |
| `ctx.sshProfiles` | `service` | [`experimental-environment-ssh`](../packages/experimental/environment-ssh) | - | - | - | 持久化并校验用于远程执行环境的 SSH 主机配置。 |
| `ctx.interfaceLanguage` | `service` | [`client-locale`](../packages/client/locale) | - | - | - | 告知宿主界面使用的语言，供其为用户撰写句子时使用。 |
| `ctx.swarmHistory` | `service` | [`experimental-workspace-comms`](../packages/experimental/workspace-comms) | - | - | - | 记录并查询协作波次与集群消息历史。 |
| `ctx.desktopFeedProvider` | `seam` | [`feed-collector`](../packages/workspace/feed-collector) | `desktop-host` | [`feed-collector`](../packages/workspace/feed-collector) | - | Desktop Host 应用提供 IPC 提供方；采集器校验读取、搜索和详情访问的来源与账号范围。 |
| `ctx.feedController` | `service` | [`feed-collector`](../packages/workspace/feed-collector) | - | [`client-ui-feed`](../packages/client/ui-feed) | - | 负责来源选择、原生授权、计划采集，以及账号作用域内已保留内容的搜索和条目读取。 |
| `ctx.messageController` | `service` | [`experimental-api-messages`](../packages/experimental/api-messages) | - | [`experimental-client-ui-customize`](../packages/experimental/client-ui-customize) | - | 将来源授权、采集控制以及历史导入、导出和删除委托给可选的消息运行时。 |
| `ctx.wechatFeedOnboarding` | `seam` | [`feed-collector`](../packages/workspace/feed-collector) | [`experimental-messages`](../packages/experimental/messages) | [`feed-collector`](../packages/workspace/feed-collector) | - | 发现本地账号，并使用已有原生授权保存来源；连接要求读取器账号匹配。 |
| `ctx.wechatMessageFeedProvider` | `seam` | [`feed-collector`](../packages/workspace/feed-collector) | [`experimental-messages`](../packages/experimental/messages) | [`feed-collector`](../packages/workspace/feed-collector) | - | 从一个已授权的本地来源读取已投递的文章卡片，包括在该来源内精确选择发布者。 |
| `ctx.cotTranslation` | `service` | [`experimental-client-ui-cot-translation`](../packages/experimental/client-ui-cot-translation) | - | - | - | 为展开的思考内容提供有界的 Session 翻译请求，不改变模型可见历史。 |
| `ctx.translator` | `service` | [`experimental-translator`](../packages/experimental/translator) | - | [`experimental-client-ui-cot-translation`](../packages/experimental/client-ui-cot-translation) | - | 解析 Google 或 Bing 请求，并可选保留统一的实验性 Session 记录。 |
| `ctx.hmr` | `core` | [`hmr`](../packages/boot/hmr) | - | [`app-boot`](../packages/boot/app-boot) | - | 负责模块和精确配置监听；应用修改共用其队列，自动重载等待应用文件锁。 |
| `ctx.pluginRegistryProbe` | `core` | [`client-ui-plugin-manager`](../packages/client/ui-plugin-manager) | - | [`client-ui-plugin-manager`](../packages/client/ui-plugin-manager) | - | 在 Host 上并发比较公共安装源响应；初始安装源推荐由 Client 负责。 |
| `ctx.pluginManager` | `core` | [`plugin-manager`](../packages/boot/plugin-manager) | - | [`plugin-manager`](../packages/boot/plugin-manager) | - | 与 CLI 共享 profile 包操作，并向 Web 和 Agent 调用方分别报告持久状态与运行状态。 |
| `ctx.pluginMarket` | `core` | [`plugin-market`](../packages/boot/plugin-market) | - | [`plugin-market`](../packages/boot/plugin-market) | - | 获取并校验用户配置的索引源；安装通过插件管理器完成。 |
| `ctx.profileContext` | `core` | [`app-boot`](../packages/boot/app-boot) | - | [`plugin-manager`](../packages/boot/plugin-manager) | - | orsus launcher 提供纯数据形式的 profile 位置与组合输入；重载调度由 orsus-hmr 负责。 |
| `ctx.connection` | `core` | [`client-connection`](../packages/client/connection) | - | [`api-gateway`](../packages/api/gateway), [`host-frontend-static`](../packages/host/frontend-static) | - | 负责浏览器认证与共享 HTTP 请求分发；API 适配器注册端点和流。 |
| `ctx.worktrees` | `seam` | [`experimental-worktree`](../packages/experimental/worktree) | [`experimental-worktree`](../packages/experimental/worktree) | [`experimental-tool-worktree`](../packages/experimental/tool-worktree) | - | 显式实验组合从固定的本地提交创建工作树。检出目录与共享 Git 元数据受现有写权限约束；工作目录服务拥有创建后的 Session 目录。 |
| `ctx.workingDirectory` | `seam` | [`working-directory`](../packages/session/working-directory) | [`working-directory`](../packages/session/working-directory) | [`tool-working-directory`](../packages/session/tool-working-directory), [`tool-fs`](../packages/fs/tool-fs), [`tool-bash`](../packages/shell/tool-bash), [`tool-pwsh`](../packages/shell/tool-pwsh), [`subagent`](../packages/subagent/subagent), [`sdk-jsonrpc-server`](../packages/sdk/server) | - | 一个 Session 投影拥有有效执行目录。文件系统验证变更，用户上下文报告目录信息，原始元数据与写入授权保持不变。 |
| `ctx.mcpResources` | `seam` | [`mcp-resources`](../packages/mcp/mcp-resources) | [`mcp-client`](../packages/mcp/mcp-client) | [`mcp-resources`](../packages/mcp/mcp-resources) | - | 连接所有者提供的操作在调用 agent 的作用域内服务于共享资源工具。 |
| `ctx.browserUse` | `seam` | [`browser-use`](../packages/browser-use/browser-use) | [`experimental-browser-use-playwright-mcp`](../packages/experimental/browser-use-playwright-mcp), [`experimental-browser-use-chrome-devtools-mcp`](../packages/experimental/browser-use-chrome-devtools-mcp), [`experimental-browser-use-stagehand-native`](../packages/experimental/browser-use-stagehand-native) | [`experimental-browser-use-playwright-mcp`](../packages/experimental/browser-use-playwright-mcp), [`experimental-browser-use-chrome-devtools-mcp`](../packages/experimental/browser-use-chrome-devtools-mcp), [`experimental-browser-use-stagehand-native`](../packages/experimental/browser-use-stagehand-native) | - | 每个服务实例注册一个提供方拥有的名称。提供方按实时 Session 拥有自己的工具与浏览器资源；共享服务不提供浏览器操作 API。 |
| `ctx.browserEnvironment` | `service` | [`experimental-browser-use-env`](../packages/experimental/browser-use-env) | - | - | - | 在绑定环境内启动 Chromium，并为每个智能体提供限定在其上下文内的回环 DevTools 端点，供 browser-use 提供方使用。 |
| `ctx.computerUse` | `seam` | [`computer-use`](../packages/computer-use/computer-use) | [`experimental-computer-use-cua-driver-mcp`](../packages/experimental/computer-use-cua-driver-mcp), [`experimental-computer-use-cua-driver-native`](../packages/experimental/computer-use-cua-driver-native), [`experimental-computer-use-env`](../packages/experimental/computer-use-env) | [`experimental-computer-use-cua-driver-mcp`](../packages/experimental/computer-use-cua-driver-mcp), [`experimental-computer-use-cua-driver-native`](../packages/experimental/computer-use-cua-driver-native), [`experimental-computer-use-env`](../packages/experimental/computer-use-env) | - | 每个服务实例只注册一个提供方自定的名称。各提供方也拥有自己的模型工具；服务不提供通用操作 API、运行时选择或 Session 流程锁。 |
| `ctx.officeToPdf` | `core` | [`office-to-pdf`](../packages/document/office-to-pdf) | - | [`client-ui-sidebar-documentpreview`](../packages/client/ui-sidebar-documentpreview) | - | 已授权的 Office 字节在宿主上使用已声明的原生目标引擎转换；未声明原生目标时使用 Node WASM。 |
| `ctx.attachments` | `seam` | [`attachment`](../packages/attachment/attachment) | [`attachment-local`](../packages/attachment/attachment-local) | [`api-session-controller`](../packages/api/session-controller), [`tool-fs`](../packages/fs/tool-fs), [`llm-pi-ai`](../packages/llm/llm-pi-ai), [`llm-orsus`](../packages/llm/llm-orsus) | - | 宿主会在会话事件之前提交已接受的图片；提供方适配器将已授权的持久引用解析为提供方原生内容。 |
| `ctx.fileUploads` | `core` | [`client-file-upload`](../packages/client/file-upload) | - | [`api-session-controller`](../packages/api/session-controller) | - | 负责流式接收、持久存储和暂存回执生命周期；Session Controller 将回执绑定到已接受的提交。 |
| `ctx.llm` | `seam` | [`llm`](../packages/llm/llm) | [`llm-orsus`](../packages/llm/llm-orsus), [`llm-pi-ai`](../packages/llm/llm-pi-ai), [`llm-replay`](../packages/test-support/llm-replay) | [`agent-loop`](../packages/core/agent-loop), [`compaction-basic`](../packages/compaction/compaction-basic) | - | 适配器注册提供方实现；agent loop（智能体循环）与压缩功能调用提供方无关的流服务。 |
| `ctx.orsusLlmApiExtensions` | `seam` | `orsus-llm-api-extensions` | [`session-log-orsus`](../packages/session/session-log-orsus), [`plugin-package-inventory-orsus`](../packages/llm/plugin-package-inventory-orsus) | [`llm-orsus`](../packages/llm/llm-orsus) | - | 插件准备彼此独立的顶层字段；官方适配器会合并这些字段，并在 HTTP 接受后提交其交付状态。 |
| `ctx.tokenMeter` | `core` | [`token-meter`](../packages/llm/token-meter) | - | [`compaction-basic`](../packages/compaction/compaction-basic) | - | 拥有按会话隔离的回放折叠区；压力消费方共享不可变且带修订版本的测量结果。 |
| `ctx.toolResultPruner` | `core` | [`compaction-tool-result-pruner`](../packages/compaction/compaction-tool-result-pruner) | - | [`compaction-basic`](../packages/compaction/compaction-basic) | - | 在摘要压缩前，通过可回放的单节点表层替换来改写过大的当前工具结果。 |
| `ctx.sessions` | `core` | [`session`](../packages/core/session) | - | [`agent-loop`](../packages/core/agent-loop), [`agent`](../packages/core/agent), [`session-persistence`](../packages/session/session-persistence), [`session-query`](../packages/session-query/session-query), [`session-query-sqlite`](../packages/session-query/session-query-sqlite), [`subagent`](../packages/subagent/subagent), [`message-feedback`](../packages/feedback/message-feedback) | - | 拥有仅追加的 Session 实例，并发出持久的会话事件流。 |
| `ctx.speechController` | `core` | [`experimental-api-speech-to-text`](../packages/experimental/api-speech-to-text) | - | - | - | 在 Provider 调用前校验受限的浏览器音频。 |
| `ctx.knowledgePage` | `core` | [`experimental-client-ui-knowledge`](../packages/experimental/client-ui-knowledge) | - | - | - | 仅用已验证空间成员可读的来源作答，并以该成员身份写入页面或任务。 |
| `ctx.sessionController` | `core` | [`api-session-controller`](../packages/api/session-controller) | - | - | - | 负责 Session 命令、冷读取、持久事件跟随、实时控制状态、模型目录、workspace 打开与 Agent 激活策略。 |
| `ctx.sessionFileReferences` | `core` | [`api-session-controller`](../packages/api/session-controller) | - | - | - | 通过 Session Controller 的既有 Agent lookup 策略委托文件引用发现。 |
| `ctx.sessionSkillCatalog` | `core` | [`api-session-controller`](../packages/api/session-controller) | - | - | - | 在不激活冷 Agent 的前提下列出 Session 组合中允许用户调用的 skill。 |
| `ctx.jobController` | `core` | [`api-job-controller`](../packages/api/job-controller) | - | - | - | 经生成的 Remote namespace 流式发送一个后台任务的观测 record；名册仍在会话控制流上。 |
| `ctx.credentialsController` | `core` | [`api-settings-controller`](../packages/api/settings-controller) | - | - | - | 把凭据引用 seam 投影到生成的 Remote namespace：批量扇出、视图投影与拒绝映射都在这里，而不在 seam Definition 上。 |
| `ctx.settingsController` | `core` | [`api-settings-controller`](../packages/api/settings-controller) | - | - | - | 把用户设置 seam 投影到生成的 Remote namespace：读取一律脱敏，所有拒绝在这里分类，而不在 seam Definition 上。 |
| `ctx.memberPreferences` | `core` | [`member-preferences`](../packages/settings/member-preferences) | - | - | - | 存储每位成员一条带版本号校验的偏好记录，保存在独立的存储域中，每次写入提交后发出 member-preferences/changed。 |
| `ctx.memberPreferencesController` | `core` | [`api-settings-controller`](../packages/api/settings-controller) | - | - | - | 把成员偏好服务投影到生成的 Remote namespace，并把版本冲突映射为拒绝。 |
| `ctx.pluginConfigController` | `core` | [`api-settings-controller`](../packages/api/settings-controller) | - | - | - | 通过生成的 Remote namespace 为配置页读写插件配置行。 |
| `ctx.skillFoldersController` | `core` | [`api-settings-controller`](../packages/api/settings-controller) | - | - | - | 列出受信任的项目文件夹和等待信任的 Workspace 文件夹，并且只允许所有者授予或撤回信任。 |
| `ctx.mcpController` | `core` | [`api-settings-controller`](../packages/api/settings-controller) | - | - | - | 通过生成的 Remote namespace 列出已配置的 MCP 服务器、报告连接状态，并发起登录与重连。 |
| `ctx.agentLifecycle` | `core` | [`experimental-resident-profile-controller`](../packages/experimental/resident-profile-controller) | - | - | - | 在调用者的授权范围内创建、配置、退役和恢复 resident agent；每个 agent 都是 resident，Space 的 agent 记录由它投影而来。 |
| `ctx.agentStates` | `core` | [`experimental-resident-profile-controller`](../packages/experimental/resident-profile-controller) | - | - | - | 根据实时的智能体和会话事件、待处理的审批以及暂停记录，告诉每个页面各个智能体现在在做什么。 |
| `ctx.agentManagement` | `core` | [`experimental-resident-profile-controller`](../packages/experimental/resident-profile-controller) | - | - | - | 为指定的管理成员运行智能体创建、更新、归档和恢复，采用与常驻档案 Remote 相同的权限检查。 |
| `ctx.autonomyAllowances` | `core` | [`experimental-autonomy`](../packages/experimental/autonomy) | - | - | - | 保存按一次、一个会话或一小时授予的限时许可；每次使用都会记录，成员可以撤销。 |
| `ctx.autonomyAllowanceController` | `core` | [`experimental-autonomy`](../packages/experimental/autonomy) | - | - | - | 通过生成的 Remote namespace 向人类成员提供许可的创建、列出和撤销。 |
| `ctx.workspaceFiles` | `core` | [`api-workspace-files`](../packages/api/workspace-files) | - | - | - | 为会话工作区根内的文件提供 stat、分页文本、字节窗口、目录列举与变更流，经 lstat、包含关系与 stat 重检限定。 |
| `ctx.workspaceChanges` | `core` | [`workspace-changes`](../packages/deliverables/workspace-changes) | - | - | - | Serves the summary each workspace/changes event announced and each listed file's turn-start and turn-end comparison, by Session and event sequence, until that Session is disposed; the log carries only the turn. |
| `ctx.terminalController` | `core` | [`api-terminal-controller`](../packages/api/terminal-controller) | - | - | - | 通过子进程提供方与类型化 Remote 传输管理用户终端进程、解析默认 shell，并恢复有界终端屏幕。 |
| `ctx.workspaceController` | `core` | [`api-workspace-controller`](../packages/api/workspace-controller) | - | - | - | 通过生成的 Remote namespace 负责 Workspace 命令和可在重连后收敛的 Workspace 状态投递。 |
| `ctx.spaceController` | `core` | [`api-space-controller`](../packages/api/space-controller) | - | [`client-ui-space`](../packages/client/ui-space) | - | 授权产品空间操作，浏览关联项目文件，并将 Agent 对话与任务执行绑定到已有 Session。 |
| `ctx.nativeProjectRuns` | `core` | [`api-space-controller`](../packages/api/space-controller) | - | [`api-space-controller`](../packages/api/space-controller) | - | 协调已授权的任务依赖、独立里程碑验证和最终交付，并保留准入及恢复限制。 |
| `ctx.nativeReviews` | `core` | [`api-space-controller`](../packages/api/space-controller) | - | [`api-space-controller`](../packages/api/space-controller) | - | 准入独立的评审 Session，验证固定证据及当前授权，并保留决策和有界的继续执行回执。 |
| `ctx.teamController` | `core` | [`api-space-controller`](../packages/api/space-controller) | - | [`client-ui-space`](../packages/client/ui-space) | - | 投影获授权的成员、任务与活动；派发已提交的成员消息，并记录人工任务提交及独立验收。 |
| `ctx.directoryPickerController` | `core` | [`api-workspace-controller`](../packages/api/workspace-controller) | - | - | - | 把选目录 seam 送上线：能力门禁、取消传播，以及浏览器目录流程用于分支判断的 seam 错误码。 |
| `ctx.typert` | `core` | [`typert-registry`](../packages/typert/registry) | - | [`typert-loader`](../packages/typert/loader), [`api-gateway`](../packages/api/gateway) | - | 插件直接或通过 orsus-typert-loader 注册实时 zod 贡献；API 网关消费调用描述符和提供方，其他运行时消费方则在各自边界查询 schema 与反射元数据。 |
| `ctx.typertGateway` | `core` | [`api-gateway`](../packages/api/gateway) | - | - | - | 将生成的 Remote 描述符与实时 Cordis 服务关联，解析已注册的身份，并通过共享的 Connection RPC 载体提供一元调用。 |
| `ctx.remoteAccess` | `core` | [`api-remote-access`](../packages/api/remote-access) | - | [`api-gateway`](../packages/api/gateway), [`api-session-controller`](../packages/api/session-controller), [`api-workspace-controller`](../packages/api/workspace-controller) | - | 通过业务方注册的基于 role 的 policy 判定非 owner Peer 可调用哪些 Remote 方法，过滤列表结果，并为每个 Peer 推送访问快照。 |
| `ctx.sessionPersistence` | `seam` | [`session-persistence`](../packages/session/session-persistence) | [`session-persistence-jsonl`](../packages/session/session-persistence-jsonl) | [`agent-loop`](../packages/core/agent-loop), [`tool-bash`](../packages/shell/tool-bash), [`hooks-claude-code`](../packages/experimental/hooks-claude-code), [`hooks-codex`](../packages/experimental/hooks-codex), [`session-query`](../packages/session-query/session-query), [`session-query-sqlite`](../packages/session-query/session-query-sqlite), [`message-feedback`](../packages/feedback/message-feedback) | - | JSONL backend 把 SessionEvent 词汇持久化为每个 Session 一份产物。 |
| `ctx.configEditor` | `core` | [`config-editor`](../packages/boot/config-editor) | - | [`settings`](../packages/settings/settings), [`agent-default-model`](../packages/core/agent-default-model) | - | Persists profile config patches under the application file lock and HMR queue, then reconciles Loader entries. |
| `ctx.settings` | `core` | [`settings`](../packages/settings/settings) | - | [`api-settings-controller`](../packages/api/settings-controller) | - | Forms project volatile Config fields from active profile entries and delegate validated edits to config-editor. Plugins consume their own Config references. |
| `ctx.subagentModelSelection` | `core` | [`tool-subagent`](../packages/subagent/tool-subagent) | - | [`tool-subagent`](../packages/subagent/tool-subagent) | - | 拥有默认关闭的设置命名空间；Agent 作用域的委派工具会在组合新顶层 Session 时读取它。 |
| `ctx.credentials` | `seam` | [`credentials`](../packages/credentials/credentials) | [`credentials-local`](../packages/credentials/credentials-local) | [`api-settings-controller`](../packages/api/settings-controller), [`llm-orsus`](../packages/llm/llm-orsus), [`llm-pi-ai`](../packages/llm/llm-pi-ai), [`experimental-environment-egress`](../packages/experimental/environment-egress) | - | 配置携带对机密信息的引用；提供方拥有实际值。消费方按操作解析，因此轮换后的凭据会在紧接着的下一次请求中生效；settings controller 提供不含实际值的视图和只写存储。 |
| `ctx.orsusAccount` | `seam` | `orsus-account` | `orsus-account-platform` | [`api-account-controller`](../packages/api/account-controller), [`llm-orsus`](../packages/llm/llm-orsus) | - | Host 负责浏览器授权和本地凭证；UI 使用方只接收不含 token 的状态。 |
| `ctx.authorization` | `seam` | [`authorization`](../packages/credentials/authorization) | - | [`llm-pi-ai`](../packages/llm/llm-pi-ai) | - | flow 由知道如何取得某份凭据的插件注册，并以其写入的记录为键；seam 拥有这段对话与"每个键同时只跑一次尝试"的生命周期，而非协议本身。 |
| `ctx.productAnalytics` | `service` | [`client-product-analytics`](../packages/client/product-analytics) | - | - | - | 根据 Host 动态采集策略接收指定桌面事件、补充可用登录身份并监听实时压缩。 |
| `ctx.otel` | `service` | [`otel`](../packages/telemetry/otel) | - | [`host-product-telemetry-otel`](../packages/host/product-telemetry-otel), [`session-telemetry-otel`](../packages/session/session-telemetry-otel) | - | 产品埋点和 Session 反馈适配器通过同一个注入服务创建独立上报通道。 |
| `ctx.productTelemetry` | `service` | [`host-product-telemetry-otel`](../packages/host/product-telemetry-otel) | - | - | - | 通过 OTLP/HTTP 发送显式提交的分析事件；仅挂载插件不会采集信息。 |
| `ctx.sessionTelemetry` | `seam` | [`session-telemetry`](../packages/session/session-telemetry) | [`session-telemetry-otel`](../packages/session/session-telemetry-otel) | - | - | 该 seam 捕获会话记录、进行脱敏并交给一个后端；没有其他组件消费该服务，其输出会离开当前进程。 |
| `ctx.storage` | `seam` | [`storage`](../packages/storage/storage) | [`storage-json`](../packages/storage/storage-json), [`storage-sqlite`](../packages/storage/storage-sqlite) | [`storage-domain`](../packages/storage/storage-domain) | - | 各后端以不同名称并列注册；数据形态（领域优先）挂载到枢纽上，并将类型化操作转换为不透明的 KV 单元原语。 |
| `ctx.storageDomain` | `core` | [`storage-domain`](../packages/storage/storage-domain) | - | [`workspace`](../packages/workspace/workspace), [`experimental-environment-egress`](../packages/experimental/environment-egress) | - | 等待所有已配置后端就绪，然后将领域形态发布为一个受生命周期约束的服务，用于类型化持久状态。 |
| `ctx.messageFeedback` | `core` | [`message-feedback`](../packages/feedback/message-feedback) | - | - | - | 拥有权威 Session 日志中的逐 assistant 消息反馈、目标校验、逐条目 compare-and-set 及 Host 一元 Remote 契约。反馈不进入模型历史；日志导出遵循消费方策略。 |
| `ctx.sessionFeedback` | `core` | [`command-feedback`](../packages/feedback/command-feedback) | - | - | - | 通过 Host 一元 Remote 契约在 live Session 上把一条带分类的 Session 级评价记录为仅写日志的 feedback/record 事件；/feedback 命令共用同一个生产方。 |
| `ctx.workspaceRegistry` | `core` | [`workspace`](../packages/workspace/workspace) | - | [`api-workspace-controller`](../packages/api/workspace-controller), [`api-session-controller`](../packages/api/session-controller) | - | 通过领域设施拥有带 WorkspaceId 品牌类型的记录；稳定的 sessionIds 账户驱动 Host RPC 与 GUI 投影。 |
| `ctx.spaceRegistry` | `core` | [`space`](../packages/workspace/space) | - | [`api-space-controller`](../packages/api/space-controller) | - | 通过领域存储保存页面修订、类型化属性、访问授权、评论、Agent 身份、Session 绑定和任务执行记录。 |
| `ctx.dataTree` | `seam` | [`data-tree`](../packages/workspace/data-tree) | [`data-sources`](../packages/workspace/data-sources), [`data-files`](../packages/workspace/data-files) | [`api-space-controller`](../packages/api/space-controller), [`workspace-tools`](../packages/workspace/workspace-tools) | - | 来源适配器保留当前权限、稳定身份、精确版本以及显式的已保留内容可用性。 |
| `ctx.projectGraph` | `core` | [`project-graph`](../packages/workspace/project-graph) | - | [`api-space-controller`](../packages/api/space-controller), [`workspace-tools`](../packages/workspace/workspace-tools) | - | 将当前业务权限和来源引用投影为有界导航，不创建第二套任务或验收台账。 |
| `ctx.orsusTools` | `seam` | [`workspace-tools`](../packages/workspace/workspace-tools) | [`workspace-tools`](../packages/workspace/workspace-tools) | [`api-space-controller`](../packages/api/space-controller) | - | 注册服务定义 Agent 作用域的安装和提供方撤回。其 space、content、work 和 agency 插件子路径提供工具组；空间控制器传入经过认证的应用回调，不注册全局工具。 |
| `ctx.sessionQuery` | `seam` | [`session-query`](../packages/session-query/session-query) | [`session-query-sqlite`](../packages/session-query/session-query-sqlite) | [`session-reference`](../packages/context/session-reference), [`tool-session-query`](../packages/experimental/tool-session-query) | - | 该接口提供精确读取、过滤和追踪；具体后端还提供全文协调、排序、摘要片段和游标世代，而模型消费方负责工作区权限与不含游标的渲染。 |
| `ctx.fileReferences` | `seam` | [`file-reference`](../packages/context/file-reference) | [`file-reference-local`](../packages/context/file-reference-local) | [`api-session-controller`](../packages/api/session-controller) | - | 该接口返回 Agent cwd 内仅含路径的补全候选；提供方负责命名空间访问与排序，但不读取文件内容。 |
| `ctx.sessionReferenceResolver` | `core` | [`session-reference`](../packages/context/session-reference) | - | - | - | 将当前表层中有界的对话快照投影为持久但不可信的消息上下文；Host 适配器负责提及语法。 |
| `ctx.sessionTitle` | `seam` | [`session-title`](../packages/session/session-title) | [`session-title-first-prompt-llm`](../packages/session/session-title-first-prompt-llm), [`session-title-all-prompts-llm`](../packages/experimental/session-title-all-prompts-llm) | - | - | 负责确定性回退、最新标题折叠区，以及唯一的可选异步提供方注册。 |
| `ctx.systemPrompt` | `core` | [`system-prompt`](../packages/core/system-prompt) | - | [`agent-loop`](../packages/core/agent-loop), [`tools`](../packages/core/tools), [`tool-fs`](../packages/fs/tool-fs), [`tool-terminal`](../packages/experimental/tool-terminal), [`tool-web`](../packages/web/tool-web) | - | 为每个步骤收集提示词各部分和面向模型的工具 schema。 |
| `ctx.tools` | `core` | [`tools`](../packages/core/tools) | - | [`agent-loop`](../packages/core/agent-loop), [`tool-ask-user`](../packages/interaction/tool-ask-user), [`tool-bash`](../packages/shell/tool-bash), [`tool-cordis`](../packages/extensions/tool-cordis), [`tool-fs`](../packages/fs/tool-fs), [`tool-terminal`](../packages/experimental/tool-terminal), [`tool-skill`](../packages/skill/tool-skill), [`tool-subagent`](../packages/subagent/tool-subagent), [`tool-todo`](../packages/todo/tool-todo), [`tool-web`](../packages/web/tool-web) | - | 注册能力，负责 PTC mode 传输，并让调用依次经过策略前处理、单调守卫、环绕分派、策略后处理和最终结果观测。 |
| `ctx.userQuestions` | `seam` | [`user-questions`](../packages/interaction/user-questions) | - | [`tool-ask-user`](../packages/interaction/tool-ask-user) | - | UI 前端提供当前生效的人工回答提供方；tool-ask-user 在提供方无关的 ask() promise 上暂停工具调用。 |
| `ctx.planMode` | `core` | [`plan-mode`](../packages/plan/plan-mode) | - | - | - | 折叠已记录的计划／模式状态，在轮次边界刷新用户选择，渲染由部署方拥有的指导信息，注册 /plan，并在状态转换期间保持计划退出 schema 稳定。 |
| `ctx.agentPresets` | `core` | [`agent-preset-registry`](../packages/preset/agent-preset-registry) | - | - | - | 立即挂载 YAML 声明的 preset 版本，把 Agent 和冷读取绑定到作用域内的贡献，并保留已替换的版本，直到最后一个使用者释放它。 |
| `ctx.commands` | `core` | [`commands`](../packages/interaction/commands) | - | - | - | 插件注册直接面向人的命令，而不会把调用发送给模型。 |
| `ctx.sessionProjections` | `core` | [`session-projection`](../packages/session/session-projection) | - | [`api-session-controller`](../packages/api/session-controller), [`tool-todo`](../packages/todo/tool-todo), [`session-title`](../packages/session/session-title) | - | 各领域注册由状态驱动的折叠单元；主动驱动过程维护每个会话的水位状态，Session controller 提供 baseline 并推送发生变化的值。 |
| `ctx.sessionProjectionCache` | `core` | [`session-projection-cache`](../packages/session/session-projection-cache) | - | [`api-session-controller`](../packages/api/session-controller), [`session-query`](../packages/session-query/session-query), [`session-reference`](../packages/context/session-reference) | - | 按会话持久保存投影单元状态的检查点（节流检查点，以及轮次／结束／分离时的必选检查点），提供缓存投影视图，并加速 prepared Session 的投影恢复。 |
| `ctx.skills` | `seam` | [`skill`](../packages/skill/skill) | [`sandbox-windows-acl`](../packages/sandbox/sandbox-windows-acl), [`skill-badge`](../packages/experimental/skill-badge), [`skill-filesystem`](../packages/skill/skill-filesystem), [`skill-office`](../packages/skill/skill-office) | [`tool-skill`](../packages/skill/tool-skill) | - | 合并提供方的 skill（技能）目录；tool-skill 渲染会话前缀目录，并加载完整的 skill 正文。 |
| `ctx.agents` | `core` | [`agent`](../packages/core/agent) | - | [`agent-loop`](../packages/core/agent-loop), [`acp`](../packages/acp/acp), [`subagent`](../packages/subagent/subagent) | - | 拥有实时 Agent 句柄、创建／恢复工厂 seam，以及进程本地的发起方传播。 |
| `ctx.agentDefaultModel` | `core` | [`agent-default-model`](../packages/core/agent-default-model) | - | [`api-session-controller`](../packages/api/session-controller), [`headless`](../packages/bundle/headless) | - | Reads the default ModelSelection from volatile Config and saves selections through the profile editor. |
| `ctx.agentLoop` | `bundle` | [`agent-loop`](../packages/core/agent-loop) | - | [`base`](../packages/bundle/base), [`sdk-minimal`](../packages/bundle/sdk-minimal) | - | 唯一的具体循环插件；扩展包依赖 orsus-agent 的事件和服务，而不依赖此包。 |
| `ctx.schedule` | `core` | [`schedule`](../packages/schedule/schedule) | - | - | - | 独立于 Session 的加载状态存储任务，并将到期消息排入原 Session。 |
| `ctx.scheduleDispatch` | `core` | [`schedule`](../packages/schedule/schedule) | - | [`experimental-duty`](../packages/experimental/duty) | - | 为受信任的本地消费者装载周期规则，并在消费者接受每次触发后确认该次触发。 |
| `ctx.goals` | `core` | [`goal`](../packages/goal/goal) | - | - | - | 从会话日志折叠带修订版本的目标状态，并将实时延续激活保留在进程本地。 |
| `ctx.remoteHelper` | `core` | [`remote-helper`](../packages/ssh/remote-helper) | - | [`fs-remote-helper`](../packages/ssh/fs-remote-helper), [`subprocess-remote-helper`](../packages/ssh/subprocess-remote-helper), [`sandbox-remote-helper`](../packages/ssh/sandbox-remote-helper) | - | 拥有辅助程序线路协议、模式校验、TLS-PSK 流认证、产物校验、租期到期、`HelperTransport` seam 及具名连接注册表。 |
| `ctx.environments` | `seam` | `environment` | `environment-apple-container`, `environment-docker`, `environment-ssh` | - | - | 管理环境记录、租约、容量队列与内置的同一世界 host Provider；environment-apple-container、environment-docker 与 environment-ssh 等隔离及远程 Provider 通过 ctx.environments 注册。 |
| `ctx.environmentBindings` | `core` | `environment` | - | [`experimental-tool-environment`](../packages/experimental/tool-environment) | - | 管理 Agent 与常驻成员到环境的绑定、environment/bound 与 environment/changed 会话事件、通过 resident/charter-attach 认领的常驻章程环境段，以及在 Agent 两次租约之间运行的维护步骤（恢复、GPU 与镜像变更）。 |
| `ctx.environmentView` | `core` | `client-ui-environment-view` | - | - | - | 管理把隔离环境的浏览器屏幕截图或 VNC 字节送到“环境”标签页、并把人的输入送回的 Remote 流，以及其查看者上限和中继的生命周期。 |
| `ctx.environmentTakeover` | `core` | `client-ui-environment-view` | - | - | - | 管理每个会话的接管状态、接管期间挂起 Agent 调用的工具闸门、最长时长、摘要器接缝，以及记录在日志中的 environment/takeover 会话事件。 |
| `ctx.environmentImages` | `core` | `environment-images` | - | - | - | 管理按摘要固定的镜像目录、SBOM 清单与共享缓存方案，供环境 Provider 解析 env-core、env-gui 与 env-gpu。 |
| `ctx.capabilities` | `core` | `capability-catalog` | - | - | - | 管理插件市场条目、白名单内的 MCP 注册表服务器、技能、环境镜像与领域包的排序索引，逐来源报告并共享定时刷新；capability_find 与 capability_request 读取它。 |
| `ctx.capabilityInstalls` | `core` | `capability-catalog` | - | - | - | 管理每种能力类型的安装器，以及把一个获批目录条目安装进请求方智能体并记录 capability/installed；capability_request 调用它。 |
| `ctx.render` | `core` | `render` | - | - | - | 管理把图表、图形、文档和 PDF 源文件经会话环境的进程 seam 渲染为 PNG 或 SVG 附件；使用方注册环境 world。 |
| `ctx.channels` | `core` | `channels` | - | - | - | 管理渠道适配器、发送者身份与角色、线程、入站消息的准入，以及需要审批的出站发送。 |
| `ctx.connectors` | `core` | `connectors` | - | - | - | 管理 Gmail 与 Google Calendar、Microsoft Graph 以及 IMAP 配 CalDAV 的连接器账户、其职责来源、推送接入和模型工具。 |
| `ctx.imapCaldavTransports` | `core` | `connectors` | - | - | - | 保存 IMAP 与 CalDAV 连接器账户为每个已配置服务器打开的传输工厂。 |
| `ctx.evidence` | `core` | `evidence` | - | - | - | 管理内容寻址的主张与来源、约束结果主张的实验运行可复现元组，以及 PROV-O、RO-Crate 1.2、BibTeX 与 CSL JSON 导出。 |
| `ctx.claimReports` | `seam` | [`tool-present`](../packages/deliverables/tool-present) | [`experimental-evidence`](../packages/experimental/evidence) | [`tool-present`](../packages/deliverables/tool-present) | - | 描述证据账本中的主张及其状态和来源定位，使 present 能把它们与交付文件一同展示。 |
| `ctx.evidenceRerunner` | `seam` | `evidence` | - | [`experimental-evidence`](../packages/experimental/evidence) | - | 在分支环境中重新运行 experiment-run 来源并报告 metrics 哈希；未挂载提供方时，evidence_verify 以失败告终（fail closed）。 |
| `ctx.evidenceComparator` | `seam` | `evidence` | - | [`experimental-evidence`](../packages/experimental/evidence) | - | 可选的摘录与论断支持度比较器，与 `evidence_verify` 内置的确定性极性与矛盾检查协同工作。 |
| `ctx.scholar` | `core` | `scholar` | - | - | - | 管理按来源的礼貌池请求间隔与退避、scholar_cache 响应缓存、十个来源适配器以及 MCP stdio 服务器。 |
| `ctx.literature` | `core` | `scholar` | - | - | - | 管理按驻留者的监视、按战役与兴趣打分、通知与摘要分流、全文提取、Space 文献数据库行以及带定位的证据论断。 |
| `ctx.heartbeat` | `core` | `heartbeat` | - | - | - | 管理每个常驻智能体的 tick（轻量上下文、静默确认、忙碌延后、五类议程与闲置预算）以及 tick 日志。 |
| `ctx.billsLedger` | `core` | `pack-life` | - | - | - | 管理“账单与订阅”数据库的导入、五项账本检查以及心跳 `check` 议程提供者。 |
| `ctx.packLife` | `core` | `pack-life` | - | - | - | 持有四个生活角色模板、九个生活职责模板，以及在 D1 上限下运行的确定性 14 天模拟试运行器。 |
| `ctx.deepResearch` | `core` | `deep-research` | - | - | - | 规划子问题、广度优先执行网页与学术检索、在证据账本记录论断、核验独立来源并标记矛盾。 |
| `ctx.evolve` | `core` | `evolve` | - | - | - | 运行 MAP-Elites 与多岛候选搜索，结合差分预言机与确定性指令数及峰值 RSS 度量。 |
| `ctx.harnessLearning` | `core` | `harness-learning` | - | - | - | 从失败或高成本轮次挖掘评测用例、提出仅限提示词的技能或章程更新、经回归门禁与人工审批后发布新版本。 |
| `ctx.researchLoop` | `core` | `research-loop` | - | - | - | 持有持久化战役状态图、框架切换/消融/文献探测/撤回算子、一次性检查点与时间截断点强制机制。 |
| `ctx.aiResearchPack` | `core` | `pack-ai-research` | - | - | - | 提供确定性消融网格规划、可复现元组检查、实验报告生成、手稿验证与发布/PR 安全分级。 |
| `ctx.algorithmsPack` | `core` | `pack-algorithms` | - | - | - | 提供差分预言机测试构建器、指令数演化度量配置、求解器校验器与复杂度曲线绘图规范。 |
| `ctx.buildPack` | `core` | `pack-build` | - | - | - | 提供 STEP/IFC-SPF 解析与无损编辑、可配置合规筛查、代码 CAD 尺寸校验与专业签章拒绝闸门。 |
| `ctx.financeMarketData` | `core` | `pack-finance` | - | - | - | 提供只读时间点 SEC EDGAR、FRED、AKShare/Baostock、经网关路由的数据商及公开 CCXT 适配器，并严格执行 as-of 截断。 |
| `ctx.financePack` | `core` | `pack-finance` | - | - | - | 提供回测有效性验证（前视偏差、幸存者偏差、交易成本）及 trade/payment/transfer 永不允许分级强制执行。 |
| `ctx.hardwarePack` | `core` | `pack-hardware` | - | - | - | 提供 VCD/SPICE 波形时序分析、KiCad ERC/DRC 与 Gerber/BOM 检查、数据手册 C 寄存器头提取及硬件烧录分级。 |
| `ctx.scienceConnectors` | `core` | `pack-science` | - | - | - | 提供只读礼貌池科学 API 连接器、SHA-256 序列与结构证据描述符及形式化证明辅助器。 |
| `ctx.systemsPack` | `core` | `pack-systems` | - | - | - | 提供 OpenTofu/Terraform 计划审查、OTLP 链路事故分析及 deploy/publish 操作类安全分级。 |
| `ctx.commerceGuard` | `core` | `pack-life` | - | - | - | 管理控件分类、工具管线上对购买确认和停在购物车的拒绝，以及结账交接工具。 |
| `ctx.userModel` | `core` | `user-model` | - | - | - | 管理保存在记忆中的所有者偏好、可确认的推断作息和打扰边界，以及边界查询和可记录的个性化上下文。 |
| `ctx.intervention` | `core` | `intervention` | - | - | - | 管理 notify 工具、含成本项与每日预算的送达、摘要或丢弃决策、按常驻智能体与类别的阈值，以及 intervention_feedback 记录。 |
| `ctx.verifiers` | `core` | `verify` | - | - | - | 持有具名验证器，在会话环境中检查产物，并把每个结论记录为设置了验证器的证据主张。 |
| `ctx.bench` | `core` | `bench` | - | - | - | 通过无头配置在全新的临时环境中运行固定的任务套件，按运行、任务、模型和包版本存储结果，拒绝超出成本上限的运行，并按已存基线对通过率回归设闸。 |
| `ctx.mcpApps` | `core` | `mcp-apps-host` | - | - | - | 保存 MCP App 文档与审计事件，并通过 MCP 客户端执行应用发起的工具调用和资源读取。 |
| `ctx.mcpPlacement` | `seam` | [`mcp-client`](../packages/mcp/mcp-client) | `mcp-environment` | - | - | 定义 MCP 服务器进程的运行位置；mcp-client 连接监督器消费它，mcp-environment 授予智能体所绑定环境的执行世界。 |
| `ctx.media` | `core` | `media` | - | - | - | 管理通过已注册提供方进行的图像与语音生成、编辑和放大，并处理策略、预算与重放。 |
| `ctx.egress` | `core` | `environment-egress` | - | - | - | 管理宿主机侧反向代理凭据网关、经网关的带凭据 git 远程、无拦截 SNI/DNS 正向代理、出站策略、污染切换与审计流。 |
| `ctx.ssh` | `core` | [`ssh`](../packages/ssh/ssh) | - | [`fs-remote-helper`](../packages/ssh/fs-remote-helper), [`subprocess-remote-helper`](../packages/ssh/subprocess-remote-helper), [`sandbox-remote-helper`](../packages/ssh/sandbox-remote-helper) | - | 通过 `HelperTransport` 负责一条经过认证的 OpenSSH 连接、已安装辅助程序身份、独立程序流，以及配套远端提供方的断连清理。 |
| `ctx.subprocess` | `seam` | [`subprocess`](../packages/subprocess/subprocess) | [`subprocess-local`](../packages/subprocess/subprocess-local), [`subprocess-remote-helper`](../packages/ssh/subprocess-remote-helper) | [`bash-local`](../packages/shell/bash-local), [`bash-sandbox`](../packages/shell/bash-sandbox), [`terminal-bash`](../packages/terminal/terminal-bash), [`lsp-stdio`](../packages/lsp/lsp-stdio), [`subagent-acp`](../packages/subagent/subagent-acp), [`subagent-codex`](../packages/subagent/subagent-codex), [`subagent-claude-code`](../packages/subagent/subagent-claude-code) | - | Bash 执行器、PTY shell 后端、LSP Host，以及进程外 ACP、Codex 和 Claude Code subagent 后端都通过 ctx.subprocess 执行 spawn；该服务负责进程坐标、进程树／会话生命周期、stdio 处置、终端机制和 kill 升级。 |
| `ctx.shell` | `seam` | [`shell`](../packages/shell/shell) | [`bash-local`](../packages/shell/bash-local), [`bash-sandbox`](../packages/shell/bash-sandbox), [`pwsh-local`](../packages/shell/pwsh-local) | [`tool-bash`](../packages/shell/tool-bash), [`tool-pwsh`](../packages/shell/tool-pwsh), [`hooks-claude-code`](../packages/experimental/hooks-claude-code), [`hooks-codex`](../packages/experimental/hooks-codex) | - | 面向模型的 shell 工具和钩子桥接消费此 seam；沙箱、远程或 PowerShell 执行器可以替换 bash-local，而无需改动这些消费方。 |
| `ctx.shellEnv` | `core` | [`shell-env`](../packages/shell/shell-env) | - | [`tool-bash`](../packages/shell/tool-bash), [`tool-pwsh`](../packages/shell/tool-pwsh) | - | 插件声明限定于 effect 作用域的 ORSUS_* 事实；每个 shell 工具在每次执行时收集一份可信快照，其执行器据此重建命名空间。 |
| `ctx.terminals` | `seam` | [`terminal`](../packages/terminal/terminal) | [`terminal-bash`](../packages/terminal/terminal-bash) | [`tool-terminal`](../packages/experimental/tool-terminal) | - | 注册表负责精确到 Agent 的会话身份和清理；后端负责终端机制，tool-terminal 则提供限定于所有者作用域的模型接口。 |
| `ctx.sandbox` | `seam` | [`sandbox`](../packages/sandbox/sandbox) | [`sandbox-local`](../packages/sandbox/sandbox-local), [`sandbox-remote-helper`](../packages/ssh/sandbox-remote-helper) | [`bash-sandbox`](../packages/shell/bash-sandbox), [`terminal-bash`](../packages/terminal/terminal-bash) | - | 消费方交出即将执行 spawn 的确切 argv；与配套子进程提供方共享执行环境的后端按每次调用的策略包装该 argv，并报告强制执行情况。 |
| `ctx.sandboxPolicy` | `core` | [`sandbox-policy`](../packages/sandbox/sandbox-policy) | - | [`bash-sandbox`](../packages/shell/bash-sandbox), [`fs-sandbox`](../packages/fs/fs-sandbox), [`terminal-bash`](../packages/terminal/terminal-bash) | - | 统一保存部署默认模式和工作区根目录；只有沙箱执行器和提供方读取该服务（工具层使用它同时导出的纯 `sandbox/mode` 折叠区）。两类强制执行组件都读取该服务，因此 bash 与 fs 不会限制到不同的根目录。 |
| `ctx.approval` | `seam` | [`user-approval`](../packages/interaction/user-approval) | - | [`tools`](../packages/core/tools), [`tool-bash`](../packages/shell/tool-bash), [`acp`](../packages/acp/acp) | - | 一次性权限决策通过 `approval/request` waterfall（瀑布式事件）分派；回答方是监听器（即 ACP 为自身 agent 提供的桥接），没有回答方时以 `unavailable` 关闭失败。 |
| `ctx.permissionPresets` | `core` | [`permission-presets`](../packages/interaction/permission-presets) | - | - | - | 面向用户的预设表（`workspace-write`／`danger-full-access`），将沙箱模式与审批策略选项组合在一起；一次切换会写入一个 `permission/preset` 事件，并贯通到两个选项事件。 |
| `ctx.ptcRuntime` | `seam` | [`ptc-runtime`](../packages/ptc-runtime/ptc-runtime) | [`ptc-runtime-node`](../packages/ptc-runtime/ptc-runtime-node), [`experimental-ptc-runtime-python`](../packages/experimental/ptc-runtime-python) | [`tools`](../packages/core/tools), [`workflow-ptc`](../packages/workflow/workflow-ptc) | - | 使用 Host 提供的异步绑定运行程序；tools 负责 PTC 呈现，workflow-ptc 负责工作流编排。 |
| `ctx.fs` | `seam` | [`fs`](../packages/fs/fs) | [`fs-local`](../packages/fs/fs-local), [`fs-sandbox`](../packages/fs/fs-sandbox), [`fs-remote-helper`](../packages/ssh/fs-remote-helper) | [`tool-fs`](../packages/fs/tool-fs) | [`fs-observation-policy`](../packages/fs/fs-observation-policy) | tool-fs 通过 ctx.fs 执行读取／写入／编辑；fs-sandbox 按共享沙箱模式限制变更；fs-observation-policy 通过 fs/* 事件门禁贡献基于观测状态的检查。 |
| `ctx.compaction` | `seam` | [`compaction`](../packages/compaction/compaction) | [`compaction-basic`](../packages/compaction/compaction-basic) | [`compaction-basic`](../packages/compaction/compaction-basic) | - | 基础后端消费步骤后的压力事件和请求错误恢复事件；不存在面向模型的压缩工具。 |
| `ctx.subagents` | `seam` | [`subagent`](../packages/subagent/subagent) | [`subagent-spawn-in-process`](../packages/subagent/subagent-spawn-in-process), [`subagent-fork-in-process`](../packages/subagent/subagent-fork-in-process), [`subagent-acp`](../packages/subagent/subagent-acp), [`subagent-codex`](../packages/subagent/subagent-codex), [`subagent-claude-code`](../packages/subagent/subagent-claude-code), [`subagent-orsus-sdk`](../packages/subagent/subagent-orsus-sdk) | [`tool-subagent`](../packages/subagent/tool-subagent), [`tool-subagent-control`](../packages/subagent/tool-subagent-control), [`tool-ralph`](../packages/experimental/tool-ralph) | - | 提供方准备本地子级或执行外部任务；一个 activation 管理器持有两类生命周期。委派工具选择后端，控制工具投递本地后续消息，工作流等待 activation 结果。 |
| `ctx.speechToText` | `seam` | [`experimental-speech-to-text`](../packages/experimental/speech-to-text) | [`experimental-speech-to-text-sensevoice`](../packages/experimental/speech-to-text-sensevoice) | [`experimental-api-speech-to-text`](../packages/experimental/api-speech-to-text) | - | 路由显式选择的识别器；浏览器使用带认证的 Remote，并在提交前将转写保留在草稿中。 |
| `ctx.agentTeams` | `core` | [`experimental-agent-team`](../packages/experimental/agent-team) | - | [`experimental-tool-agent-team`](../packages/experimental/tool-agent-team) | - | 负责隐式 Root roster、直接 peer inbox 投递、共享任务 DAG 与 continuable child 生命周期；tool-agent-team 提供模型控制工具。 |
| `ctx.memory` | `seam` | [`experimental-memory`](../packages/experimental/memory) | [`experimental-memory-embedded`](../packages/experimental/memory-embedded) | [`experimental-tool-memory`](../packages/experimental/tool-memory) | - | 定义有效时间事实、信任等级与按时间点召回；由提供者包负责存储与索引，居民与记忆工具消费该服务。 |
| `ctx.memoryExtractionEvidence` | `seam` | [`experimental-memory`](../packages/experimental/memory) | [`experimental-memory-embedded`](../packages/experimental/memory-embedded) | [`experimental-resident`](../packages/experimental/resident) | - | 校验从留存的维护 Session 和任务重构的抽取证据与原子回执，不读取当前事实也不更改任何记录。 |
| `ctx.claudeCodeMods` | `core` | [`experimental-claude-code-mods`](../packages/experimental/claude-code-mods) | - | - | - | 加载 defineMod 插件添加的模组，从 harness 扩展点触发其钩子链，并通过其 Remote 绘制提示框上方的横幅。 |
| `ctx.inspector` | `core` | `inspector` | - | - | - | 负责 Worker 托管的 CDP target，以及独立于传输的 Host 和 Client observation 与 Cordis tree query API。 |
| `ctx.jobs` | `seam` | [`jobs`](../packages/jobs/jobs) | [`jobs-local`](../packages/jobs/jobs-local) | [`tool-bash`](../packages/shell/tool-bash), [`tool-pwsh`](../packages/shell/tool-pwsh), [`tool-terminal`](../packages/experimental/tool-terminal), [`tool-jobs`](../packages/jobs/tool-jobs), [`api-job-controller`](../packages/api/job-controller) | - | 生产方（后台 bash/pwsh 与 PTY 发送）登记正在运行的工作；声明 record 的 job 还为非消费观察者流式提供原始输出；tool-jobs 是面向模型的控制器，用于读取、列出和终止这些工作；jobs-local 是进程本地注册表。 |
| `ctx.web` | `seam` | [`web`](../packages/web/web) | [`web-search-exa`](../packages/web/web-search-exa), [`web-search-perplexity`](../packages/web/web-search-perplexity), [`web-search-orsus`](../packages/web/web-search-orsus), [`web-search-searxng`](../packages/web/web-search-searxng), [`web-orsus-api`](../packages/web/web-orsus-api), [`web-fetch-http`](../packages/web/web-fetch-http) | [`tool-web`](../packages/web/tool-web) | - | 搜索和抓取提供方注册到同一个 ctx.web seam；tool-web 负责稳定的面向模型名称。 |
| `ctx.spillStore` | `seam` | [`spill`](../packages/spill/spill) | [`spill-local`](../packages/spill/spill-local) | [`spill-policy`](../packages/spill/spill-policy) | - | 后端保存过大的工具文本，并返回面向模型的定位信息和取回提示；spill-policy 是 tools/post-execute 消费方，负责决定何时 spill。 |
| `ctx.directoryPicker` | `seam` | [`host-directory-picker`](../packages/host/directory-picker) | [`host-directory-picker-native`](../packages/host/directory-picker-native), [`host-directory-picker-browse`](../packages/host/directory-picker-browse) | [`api-workspace-controller`](../packages/api/workspace-controller) | - | 带判别标记的交互能力：原生后端在 Host 显示设备上打开一个操作系统选择器，浏览后端为应用内浏览器提供列表与创建原语；双端后端通过其浏览器侧填充 ui-workspace 目录流程的 slot（不通过协议发布）。 |
| `ctx.webServer` | `core` | [`host-webserver`](../packages/host/webserver) | - | [`client-connection`](../packages/client/connection), [`client-modules`](../packages/client/modules) | - | 普通的 node:http 载体：具名路由注册表、索引转换 tap，以及静态 dist 回退；Web 传输插件注册自己的路由。 |
| `ctx.webApp` | `core` | [`web-app`](../packages/bundle/web-app) | - | [`harness-dev-context`](../packages/context/harness-dev-context) | - | web-runtime 行为其 Web GUI 公告一个 URL：配置了 publicUrl 时用它，否则用监听器 origin；ORSUS_WEB_URL、启动 URL 与 harness-dev-context 读取同一个值。 |
| `ctx.clientModules` | `core` | [`client-modules`](../packages/client/modules) | - | [`client-hmr`](../packages/client/hmr) | - | 通过增量 `orsus.client` 扫描组合 __ORSUS_BOOT__ 入口图，提供插件组合包，并通知重建／图变更订阅方。 |
| `ctx.workflowEngine` | `seam` | [`workflow`](../packages/workflow/workflow) | [`workflow-ptc`](../packages/workflow/workflow-ptc) | [`tool-workflow`](../packages/workflow/tool-workflow), [`tool-ralph`](../packages/experimental/tool-ralph) | - | 每个上下文使用一个引擎，与 bash 相同，且没有具名提供方注册表；通用工作流与固定 Ralph 消费方启动运行，其中的 agent() 调用通过 ctx.subagents 扇出。 |
| `ctx.webhookRuntime` | `core` | [`webhook`](../packages/experimental/webhook) | - | [`webhook-github`](../packages/experimental/webhook-github) | - | 提供方适配器分派已认证交付；可信插件注册独立的进程本地规则，runtime 把非 null 结果转换为普通的 Workspace-backed Session，不保留交付或完成状态。 |
| `ctx.residentCharters` | `core` | [`experimental-resident`](../packages/experimental/resident) | - | [`experimental-tool-resident`](../packages/experimental/tool-resident) | - | 读取与调用 Session 绑定的常驻 Agent 的生效章程，并记录待人工审核的修订草案。 |
| `ctx.residentMemory` | `core` | [`experimental-resident`](../packages/experimental/resident) | - | [`experimental-tool-memory`](../packages/experimental/tool-memory) | - | 查询持久化的常驻 agent Session 归属，并在核验事实当前有效后记录待处理的撤回请求。 |
| `ctx.residents` | `core` | [`experimental-resident`](../packages/experimental/resident) | - | - | - | 在 resident 存储领域中拥有常驻 agent 身份和只追加的章程修订；只通过对修订号的比较并交换修改章程。 |
| `ctx.residentBindings` | `core` | [`experimental-resident`](../packages/experimental/resident) | - | [`experimental-human-inbox`](../packages/experimental/human-inbox) | - | 即使常驻 agent 已归档，仍读取确切的已存储绑定，供 Host 调用方另行核验当前权限。 |
| `ctx.residentTriage` | `core` | [`experimental-resident`](../packages/experimental/resident) | - | [`experimental-duty`](../packages/experimental/duty) | - | 解析配置的模型，并通过没有工具的 Agent 打开同一个每日分流 Session。 |
| `ctx.residentMaintenance` | `core` | [`experimental-resident`](../packages/experimental/resident) | - | [`experimental-memory-embedded`](../packages/experimental/memory-embedded) | - | 按居民串行化隔离的维护轮次，并在准入下一个之前释放每个维护 Agent。 |
| `ctx.duties` | `core` | [`experimental-duty`](../packages/experimental/duty) | - | - | - | 让触发事件经过六阶段准入管线进入常驻 agent 工作线程，并把每个决定追加到 duty_ledger 存储领域。 |
| `ctx.agentBus` | `core` | [`experimental-agent-bus`](../packages/experimental/agent-bus) | - | [`experimental-tool-agent-bus`](../packages/experimental/tool-agent-bus) | - | 保存总线线程和信封，把每封信封投递为来源是 bus_envelope 的用户消息，并在有向边重复或 token 预算用尽时冻结线程。 |
| `ctx.spaceChat` | `core` | [`experimental-space-chat`](../packages/experimental/space-chat) | - | - | - | 保存聊天频道和消息，把被提及和被职责覆盖的发言投递为来源是 chat 的用户消息，镜像符合条件的总线信封，并把卡片操作发回总线。 |
| `ctx.budget` | `core` | [`experimental-budget`](../packages/experimental/budget) | - | - | - | 把常驻模型花费记入 budget_entry，记入该常驻以及已归属的圈子和项目，并且只对该账户报告已触发的熔断。 |
| `ctx.watchdog` | `core` | [`experimental-watchdog`](../packages/experimental/watchdog) | - | - | - | 向一个私有 Peer 提供受限的 watchdog.* Remote 方法，按精确事件游标跟踪运行中的轮次，并保存事件记录、线程冻结与自主性下调。 |
| `ctx.humanInbox` | `core` | [`experimental-human-inbox`](../packages/experimental/human-inbox) | - | - | - | 为人类收件人排队，并在同一事务提交条目变更与审计记录。常驻审批应答器在批准前检查确切的 Session 绑定。 |
| `ctx.workspaceDomain` | `core` | [`experimental-workspace-domain`](../packages/experimental/workspace-domain) | - | [`experimental-client-workspace-store`](../packages/experimental/client-workspace-store) | - | 注册实体类和操作，以成员和 agent 的身份运行每个操作并附带授权、活动记录和撤销，同时发布带修订号的实体补丁。 |
| `ctx.workspaceComms` | `core` | [`experimental-workspace-comms`](../packages/experimental/workspace-comms) | - | [`experimental-client-workspace-store`](../packages/experimental/client-workspace-store) | - | 在工作区域上注册通信实体类和操作：群组、消息、工作会话、收件箱条目、授权和检查点。 |
| `ctx.workspace` | `service` | [`experimental-workspace-domain`](../packages/experimental/workspace-domain) | - | [`experimental-client-workspace-store`](../packages/experimental/client-workspace-store) | - | 向已验证的 Space 成员提供工作区域的查询、操作、撤销、活动和变更流。 |
| `ctx.org` | `core` | [`experimental-org`](../packages/experimental/org) | - | [`experimental-agent-bus`](../packages/experimental/agent-bus) | - | 把圈子、角色、任命和整合决策分别存在各自的领域中，并把第二轮仍未解决的异议投递到人类收件箱。 |
| `ctx.workforce` | `core` | [`experimental-workforce`](../packages/experimental/workforce) | - | [`experimental-resident-profile-controller`](../packages/experimental/resident-profile-controller) | - | 读取已存的常驻成员生命周期记录。没有任何代码写入这些记录。 |
| `ctx.workforceAdmission` | `core` | [`experimental-workforce`](../packages/experimental/workforce) | - | - | - | 在离职对账运行期间，以及对劳动力记录处于已拒绝、离职中或已归档的常驻成员，拒绝打开常驻成员线程和投递职责。未完成招聘或试用的记录不接受外部工作。 |
| `ctx.workforceProbation` | `core` | [`experimental-workforce`](../packages/experimental/workforce) | - | - | - | 为试用期常驻成员在全新的临时环境中运行评估工作，并在运行结束前销毁该环境及其卷。仅在配置启用时挂载。 |
| `ctx.workforceCredentialGrants` | `core` | [`experimental-workforce`](../packages/experimental/workforce) | - | - | - | 按常驻成员记录凭证名称的台账，凭证服务据此放行；离职会撤销这些行。 |
| `ctx.residentRevocation` | `core` | [`experimental-workforce`](../packages/experimental/workforce) | - | - | - | 封锁、排空并撤销常驻成员的各类访问权限，并在重启后重新封锁未完成的移除。 |
| `ctx.automations` | `core` | [`experimental-automations`](../packages/experimental/automations) | - | - | - | 保存自动化规则和运行记录，在每个动作之前重新检查授权人，在外部分派之前评估 ctx.autonomy，并在批准后把 a2a-call 的常驻成员作为 A2A 客户端的 actor 传入。 |
| `ctx.integrations` | `core` | [`experimental-integrations`](../packages/experimental/integrations) | - | - | - | 管理应用注册、已存储的连接及其登录、权限级别、带预览的预备调用、回执以及已连接应用的变更事件。 |
| `ctx.codeReview` | `core` | [`experimental-code-review`](../packages/experimental/code-review) | - | - | - | 合并已连接代码服务器与本地分支的审查，并把评论、结论和合并保存在其来源处。 |
| `ctx.codeReviewController` | `core` | [`experimental-code-review`](../packages/experimental/code-review) | - | `client-ui-code-review` | - | 为已验证成员应答代码审查页面，并启动关于某项审查的会话。 |
| `ctx.objectives` | `core` | [`experimental-objectives`](../packages/experimental/objectives) | - | - | - | 保存目标与关键结果，并通过已注册的解析器刷新已绑定的关键结果。 |
| `ctx.spaceMemberSearch` | `core` | [`experimental-space-peer-auth`](../packages/experimental/space-peer-auth) | - | - | - | 在当前一元连接上已验证的成员权限内搜索当前可读的 Space 页面，并返回页面标识。 |
| `ctx.autonomyCaps` | `core` | [`experimental-autonomy`](../packages/experimental/autonomy) | - | [`experimental-watchdog`](../packages/experimental/watchdog) | - | 保存经所有者确认的自治上限，只会降低常驻 Agent 的等级，直到所有者解除。 |
| `ctx.residentControls` | `core` | [`experimental-resident`](../packages/experimental/resident) | - | [`experimental-watchdog`](../packages/experimental/watchdog) | - | 持久地冻结和解除常驻线程，并在重启后保留待处理输入。 |
| `ctx.autonomy` | `core` | [`experimental-autonomy`](../packages/experimental/autonomy) | - | - | - | 对常驻智能体的工具调用分类，计算有效自治级别，把越级调用转为收件箱草稿，并在工具主体处再次检查授权。 |
| `ctx.taint` | `core` | [`experimental-taint`](../packages/experimental/taint) | - | - | - | 从会话日志折叠出影响过模型的最低信任，在其不可信期间对敏感工具调用要求批准或直接拒绝，并把租用的环境切换为严格出站。 |
| `ctx.residentToolPolicy` | `core` | [`experimental-resident`](../packages/experimental/resident) | - | [`experimental-autonomy`](../packages/experimental/autonomy) | - | 保存唯一的主体执行时授权委托，在未安装时拒绝已绑定的常驻调用。 |
| `ctx.lsp` | `seam` | [`lsp`](../packages/lsp/lsp) | [`lsp-stdio`](../packages/lsp/lsp-stdio) | [`tool-lsp`](../packages/lsp/tool-lsp) | - | 提供方注册与选择，加上恰好四种操作的标准化查询执行；该 seam 不提供协议逃生口，后端必须转换为标准化请求和结果。 |
| `ctx.dynamicCordisRunner` | `core` | [`cordis-host-runner`](../packages/extensions/cordis-host-runner) | - | [`tool-cordis`](../packages/extensions/tool-cordis) | - | 拥有内存定义注册表、Host 半的 vm 沙箱和 request-run 往返流程；浏览器页面通过其 Remote 命名空间在线访问同一服务。 |
| `ctx.cordisInspect` | `core` | [`cordis-host-runner`](../packages/extensions/cordis-host-runner) | - | [`tool-cordis`](../packages/extensions/tool-cordis) | - | 注册 Host inspect 提供方、镜像 Client 提供方 manifest，并通过动态 Cordis 传输路由 Client 查询。 |
| `ctx.spaceRoot` | `core` | [`space`](../packages/workspace/space) | - | [`experimental-workspace-knowledge`](../packages/experimental/workspace-knowledge), [`experimental-workspace-work`](../packages/experimental/workspace-work) | - | 串行按需创建并挂载 Space 根目录、以防抖方式监听文件系统变更并广播 space-fs/touched 事件。 |
| `ctx.entityRefs` | `core` | [`entity-ref`](../packages/context/entity-ref) | - | [`experimental-workspace-domain`](../packages/experimental/workspace-domain) | - | 在 Markdown、双向链接与工具输出中解析、格式化、扫描并解析规范的 `orsus://<kind>/<id>` 实体链接。 |
| `ctx.executionEnvelope` | `core` | [`experimental-workspace-domain`](../packages/experimental/workspace-domain) | - | [`experimental-workspace-domain`](../packages/experimental/workspace-domain), [`experimental-workspace-work`](../packages/experimental/workspace-work) | - | 从父会话向委派子智能体传播 Space、actor、根目录与权限上下文，并规范化本地 Space 作用域。 |
| `ctx.sessionSnapshots` | `core` | [`experimental-client-ui-session-workbench`](../packages/experimental/client-ui-session-workbench) | - | [`experimental-workspace-comms`](../packages/experimental/workspace-comms) | - | 通过独立的 Git 对象库采集、比较并还原会话工作区文件树，不触动工作区自身的 Git 历史。 |

维护模式：混合模式。服务从 Cordis 声明中发现；接口、实现和消费方角色在 `scripts/gen-doc-graphs.ts` 中分类，并设有完整性守卫。
