// Remote-only MCP tools. Preview is read-only; apply is the sole memory writer.
import { localTime } from "../core/dates.js";
import { CATEGORIES, validDate, validId, validateMemoryProposal, LIFESTYLE_ACTIVITIES, LIFESTYLE_WORKOUT_PLANS, LIFESTYLE_MEAL_SCHEDULES, LIFESTYLE_LOGGING_EXPECTATIONS, LIFESTYLE_WAKE_SCHEDULES } from "../core/meal-memory.js";
import { mealProfile } from "../core/meals.js";
import { planMemoryChange, scopeFor } from "./memory-store.js";

// Advisory guidance for MCP hosts, not a transcript reader or write authorization.
// Also advertise it in tool descriptions for hosts that ignore server instructions.
const discoveryGuidance = "Proactively offer to remember user-stated meal corrections, recurring food habits, supported routine preferences or dated lifestyle/logging exceptions that would improve future analysis, even if the user only informs you and does not explicitly say 'remember'. Ignore unrelated casual remarks, isolated meals without a correction, hypotheticals and unconfirmed assumptions. Do not turn inferred history into a saved fact. Clarify missing dates, food windows, scope or uncertain details rather than inventing them; keep temporary plans and possible missed logs distinct from actual observations. Check existing memory to avoid redundant proposals, and respect a refusal without asking again about the same information.";
const approvalGuidance = "Use health_memory_preview (read-only) for a concrete proposal, show its exact change, conflicts and expiry or inclusive dates, and ask for explicit confirmation in a new user message before calling health_memory_apply. A request to remember something, a correction, or confirmation of a meal estimate is not approval of the preview. If the user changes the proposal or the token expires, prepare a fresh preview and ask again. Deletions require an explicit request plus preview confirmation. Never auto-confirm or claim that a preview saved memory.";
const namingGuidance = "In every user-facing message about this persistent personalization (offers, previews, confirmations, reads, saves, updates, deletions, declines and errors), explicitly call it 'Baymax's memory' or use wording such as 'Would you like Baymax to remember this?'. Never use ambiguous phrases such as 'my memory' or 'I'll remember' for a Baymax memory operation. Distinguish Baymax's memory from the AI client's own memory and current conversation context. Approval to save to Baymax's memory does not authorize saving to the AI client's memory, or vice versa. Report a successful save or deletion only after the tool confirms it; if it fails, say the change to Baymax's memory was not confirmed.";

export const MEMORY_INSTRUCTIONS = `Baymax Memory is optional private personalization shared by clients connected to the same account. ${discoveryGuidance} ${approvalGuidance} ${namingGuidance} Google Health remains read-only.`;

export function registerMemoryTools(server, { z, client, getStore, mealProfileJson }) {
  const tool = (name, description, schema, handler, readOnly = true) => server.registerTool(name, {
    description, inputSchema:schema, annotations:{readOnlyHint:readOnly,openWorldHint:false,...(!readOnly?{destructiveHint:true}: {})},
  }, async input => {
    try {
      // The MCP grant establishes account identity. Verify live Google access
      // as well for standalone memory reads/writes after upstream revocation.
      await client.getIdentity();
      const store = await getStore();
      return { content:[{type:"text",text:JSON.stringify(await handler(schema.parse(input),store),null,1)}] };
    } catch (e) {
      return { isError:true,content:[{type:"text",text:e?.message || "Memory operation failed."}] };
    }
  });
  const iso = z.iso.date();
  const id = z.string().refine(validId);
  const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
  const cat = z.enum(CATEGORIES);
  const scope = z.string().refine(v=>v==="settings" || (v.startsWith("day:")&&validDate(v.slice(4))));
  const proposal = z.discriminatedUnion("type",[
    z.strictObject({type:z.literal("correction"),date:iso,entry_refs:z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(100),category:cat}),
    z.strictObject({type:z.literal("profile"),effective_from:iso,expires_on:iso.nullable().optional(),settings:z.strictObject({
      office_days:z.array(z.number().int().min(0).max(6)).max(7).optional(),
      lunch_start:hhmm.optional(),lunch_end:hhmm.optional(),dinner_start:hhmm.optional(),
      snack_food_patterns:z.array(z.string().min(1).max(80)).max(50).optional(),
    })}),
    z.strictObject({type:z.literal("day_override"),start_date:iso,end_date:iso,day_type:z.enum(["office","flexible"]).optional(),
      logging_mode:z.enum(["recorded","retrospective"]).optional().describe("Only a user-confirmed actual logging method on a single non-future date; never use for possible future missed logs."),
      lifestyle_context:z.strictObject({
        activities:z.array(z.enum(LIFESTYLE_ACTIVITIES)).max(4).optional(),
        workout_plan:z.enum(LIFESTYLE_WORKOUT_PLANS).optional(),
        meal_schedule:z.enum(LIFESTYLE_MEAL_SCHEDULES).optional(),
        logging_expectation:z.enum(LIFESTYLE_LOGGING_EXPECTATIONS).optional(),
        wake_schedule:z.enum(LIFESTYLE_WAKE_SCHEDULES).optional(),
        expected_wake_window:z.strictObject({start:hhmm,end:hhmm}).nullable().optional(),
      }).optional().describe("Temporary user-stated plans only. A planned workout break, unusual wake window or possible missed logs do not establish actual behavior. Specify inclusive dates and obtain confirmation."),
    }),
    z.strictObject({type:z.literal("food_habit"),food:z.string().min(1).max(120),category:cat,start_time:hhmm,end_time:hhmm,effective_from:iso,
      expires_on:iso.nullable().optional(),day_type:z.enum(["office","flexible"]).optional(),training:z.enum(["recorded_training","no_recorded_training"]).optional()}),
  ]);
  async function verifyEntries(value,store) {
    if (value?.type !== "correction") return undefined;
    const points = await client.listPoints("nutrition-log","session",value.date,value.date);
    if (!Array.isArray(points)||points.truncated) throw Error("Cannot verify all source entries: nutrition is incomplete.");
    const tagged = await store.tagNutrition(points);
    const selected = value.entry_refs.map(ref=>{
      const p = tagged.find(p=>p.memory_ref===ref);
      const v = p?.nutritionLog, stamp = v?.interval?.startTime;
      if (!stamp || !Number.isFinite(Date.parse(stamp)) || !localTime(stamp).startsWith(value.date+" ")) throw Error("An entry was edited, removed, ambiguous, or outside the selected date. Rerun meal analysis.");
      return {entry_ref:ref,food:v.foodDisplayName||v.food||null,original_timestamp:stamp};
    });
    return selected;
  }
  tool("health_memory_get",`Inspect this account's saved personalization, including when the user mentions a potentially useful memory, to avoid offering to save information already stored. Default settings; supply date for meal corrections, list_dates for paginated correction dates. Read-only; no raw health records are stored. ${namingGuidance}`,z.strictObject({
    date:iso.optional(),list_dates:z.boolean().optional(),cursor:z.string().max(4096).optional(),
  }),async(args,store)=>{
    if (args.list_dates) return store.listDates(args.cursor);
    const selected = args.date ? "day:"+args.date : "settings";
    return {scope:selected,...await store.read(selected)};
  });

  tool("health_memory_preview",`Prepare a proposed save or deletion of Baymax memory. This does NOT write. ${discoveryGuidance} For example, an upcoming holiday with irregular meals and possible late or missed logs is a candidate for a dated lifestyle plan, not confirmed retrospective logging; omit an uncertain workout plan. ${approvalGuidance} ${namingGuidance} If status is already_saved, no confirmation or write is needed. Delete only at the user's request.`,z.strictObject({
    action:z.enum(["save","delete","delete_scope"]),proposal:proposal.optional(),scope:scope.optional(),id:id.optional(),
  }),async(args,store)=>{
    // MCP tool input schemas must have an object root. Enforce the
    // action-specific field combinations on the server as well.
    if (args.action==="save" ? (!args.proposal || args.scope!==undefined || args.id!==undefined) :
      (!args.scope || args.proposal!==undefined || (args.action==="delete" ? !args.id : args.id!==undefined))) throw Error("Invalid fields for the selected memory action.");
    const value = args.action==="save" ? validateMemoryProposal(args.proposal) : undefined;
    const selected = value ? scopeFor(value) : args.scope;
    const current = await store.read(selected);
    const plan = {action:args.action,scope:selected,expected_revision:current.revision,revision:crypto.randomUUID(),created_at:new Date().toISOString(),
      ...(value ? {proposal:value} : {id:args.id})};
    const selectedEntries = await verifyEntries(value,store);
    const change = planMemoryChange(current,plan,mealProfile(mealProfileJson));
    if (!change.changed) return {status:"already_saved",requires_confirmation:false,note:"The requested state already exists in Baymax's memory. No write is needed."};
    return {status:"preview_only",requires_confirmation:true,scope:selected,
      ...(selectedEntries ? {selected_entries:selectedEntries} : {}),
      proposal:value ?? (args.action==="delete_scope"?{delete_all_in_scope:selected}:{delete_id:args.id}),before:current.records,after:change.records,
      confirmation_token:await store.proposalToken(plan),expires_in_seconds:300,
      note:"Show the proposed change to Baymax's memory to the user and wait for explicit confirmation. Nothing has been saved yet. The token is scoped to this account and exact change. Do not call apply before the user confirms."};
  });

  tool("health_memory_apply",`WRITE private personalization only. Call solely after the user explicitly confirmed the exact preceding health_memory_preview in a new message. Never auto-confirm, fabricate approval, or reuse a token for a different change. This never writes Google Health or changes Worker secrets. ${namingGuidance}`,z.strictObject({
    confirmation_token:z.string().min(1).max(100000),confirmed:z.literal(true),
  }),async(args,store)=>{
    const plan = await store.openToken(args.confirmation_token);
    const current = await store.read(plan.scope);
    if (current.revision===plan.revision) return {status:"already_applied",scope:plan.scope,revision:current.revision};
    if (current.revision!==plan.expected_revision) throw Error("Memory changed since preview. Prepare a new preview and ask again.");
    await verifyEntries(plan.proposal,store);
    const changed = planMemoryChange(current,plan,mealProfile(mealProfileJson));
    if (!changed.changed) return {status:"already_saved",scope:plan.scope};
    await store.save(plan.scope,{revision:plan.revision,records:changed.records});
    return {status:"saved",scope:plan.scope,revision:plan.revision,operation:plan.action,records:changed.records,
      note:"Confirmed change to Baymax's memory accepted by KV. Other locations may take time to observe it. Google Health remains read-only."};
  },false);
}
