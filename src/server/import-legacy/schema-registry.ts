// Prefix means the entire trusted journal, including timestamps and hashes.
// 0.10 bootstrapped the desk without adding a migration. Its managed selector
// and desk columns distinguish it from an unversioned 0.9 source.
type Columns = Readonly<Record<string, string>>;
export type SchemaCapability = {
  generation: string;
  prefix: number;
  managed: boolean;
  strictEntities: boolean;
  work: boolean;
  spatial: boolean;
  required: Columns;
  // Columns absent in the source and synthesized by manual import.
  missing: Readonly<Record<string, readonly string[]>>;
};

const legacy = {
  papers: "id pdf_path parsed_md_path",
  highlights: "id image_path",
  venues: "id logo_path",
};
const tasks = {
  ...legacy,
  workspace_state: "id jobs_paused",
  research_tasks: "id paper_id",
};
const workspace = {
  ...tasks,
  workspace_state: "id jobs_paused onboarding_completed",
  research_tasks: "id paper_id radar_item_id source_url",
  paper_qa_turns: "id paper_id result_json",
};
const feed = {
  ...workspace,
  radar_feed_facts: "entry_id effective_date",
  read_model_revision: "id version",
};
const desk = {
  ...feed,
  desk_state: "revision focus",
  desk_entries: "id paper_id anchor_json changed",
  reader_workspace: "paper_id version",
};
const workColumns = {
  engine_generation: "id generation",
  work_items: "id state",
  work_steps: "item_id step_key",
  work_gates: "id item_id",
  work_receipts: "request_id item_id",
  work_usage: "item_id step_key",
  work_holds: "kind object_id",
  work_events: "seq item_id",
  artifact_evidence: "artifact_id ordinal",
  artifact_editions: "series_id edition",
  watch_bindings: "id enabled",
  watch_members: "watch_id subject_id",
};
export const workTables = Object.keys(workColumns);
export const spatialColumns = {
  figure_clip_meta:
    "highlight_id clip_type caption_zh tags_json caption_status width height byte_size mime_type updated_at",
  desk_board_state:
    "id revision mode viewport_json nodes_json groups_json edges_json updated_at",
  desk_board_ops: "request_id action result_json created_at",
};
export const spatialTables = Object.keys(spatialColumns);
export const readingPlanColumns = {
  reading_plans_v2: "scope id seq phase payload digest",
  reading_plan_requests_v2: "scope request_id plan_id seq digest kind",
  reading_plan_receipts_v2:
    "scope plan_id receipt_id request_id rows_digest undone_by created_at undone_at",
  reading_plan_rows_v2:
    "scope receipt_id ordinal row_id paper_id task_id action task_revision stamp outcome",
};
export const readingPlanTables = Object.keys(readingPlanColumns);

const preDesk = { managed: false, strictEntities: false, work: false, spatial: false };
const preBoard = { desk_entries: ["clip_id"] };
const work = { ...desk, ...workColumns };
const board = { ...work, desk_entries: desk.desk_entries + " clip_id" };
const platform = {
  managed: true,
  strictEntities: false,
  work: true,
  spatial: true,
  required: board,
  missing: {},
};

const scheduled = { ...platform, required: { ...board, platform_due: "name due_at" } };
const feedbackColumns = {
  memory_feedback_directions: "feedback_id direction_id",
  memory_suggestion_directions: "suggestion_id direction_id",
};
export const feedbackTables = Object.keys(feedbackColumns);
const interestColumns = {
  interest_settings:
    "id learning_paused paused_at resumed_at learning_epoch updated_at",
  interest_signals:
    "id dedupe_key paper_id radar_item_id subject_title signal_kind strength polarity facet concept_key concept_label direction_ids_json venue_id attachment_token page anchor_id anchor_kind source_surface base_weight event_count occurred_at created_at updated_at deleted_at",
  interest_overrides:
    "id facet concept_key concept_label action weight_delta note created_at updated_at deleted_at",
};
export const interestTables = Object.keys(interestColumns);
const readingPlans = {
  ...scheduled,
  required: { ...scheduled.required, ...readingPlanColumns },
};

const interests = {
  ...readingPlans,
  required: { ...readingPlans.required, ...feedbackColumns, ...interestColumns },
};

// Oldest to newest. Unknown lengths (including incomplete releases) never
// inherit capabilities by inequality. Only the final generation is writable.
export const SchemaCapabilityRegistry: readonly SchemaCapability[] = [
  {
    ...preDesk,
    generation: "v0.6",
    prefix: 6,
    strictEntities: true,
    required: legacy,
    missing: {},
  },
  {
    ...preDesk,
    generation: "v0.7",
    prefix: 9,
    required: tasks,
    missing: {
      ...preBoard,
      workspace_state: ["onboarding_completed"],
      research_tasks: ["radar_item_id", "source_url"],
    },
  },
  { ...preDesk, generation: "v0.8", prefix: 10, required: workspace, missing: preBoard },
  { ...preDesk, generation: "v0.9", prefix: 11, required: feed, missing: preBoard },
  {
    ...preDesk,
    generation: "v0.10",
    prefix: 11,
    managed: true,
    required: desk,
    missing: preBoard,
  },
  {
    ...platform,
    generation: "v0.11",
    prefix: 12,
    spatial: false,
    required: work,
    missing: preBoard,
  },
  { ...platform, generation: "v0.12", prefix: 13 },
  { ...scheduled, generation: "v0.13", prefix: 14 },
  { ...scheduled, generation: "v0.14", prefix: 15 },
  { ...scheduled, generation: "v0.15", prefix: 16 },
  { ...readingPlans, generation: "v0.16", prefix: 17 },
  {
    ...readingPlans,
    generation: "v0.17",
    prefix: 18,
    required: { ...readingPlans.required, ...feedbackColumns },
  },
  { ...interests, generation: "v0.18", prefix: 19 },
  { ...interests, generation: "v0.19", prefix: 20 },
];
export const currentGeneration = SchemaCapabilityRegistry.at(-1)!.generation;
export const managedGenerations = SchemaCapabilityRegistry.filter(
  (schema) => schema.managed,
)
  .map((schema) => schema.generation)
  .reverse();
export const previousGenerations = managedGenerations.slice(1);
