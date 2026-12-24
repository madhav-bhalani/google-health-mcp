import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { createMemoryStore, planMemoryChange } from "../src/remote/memory-store.js";
import { registerMemoryTools } from "../src/remote/memory-tools.js";
import { registerTools } from "../src/core/tools.js";
import { validateMemoryProposal, settingsForDate } from "../src/core/meal-memory.js";
import { setTimeZone } from "../src/core/dates.js";
import { analyzeMeals, mealProfile, totals as mealTotals } from "../src/core/meals.js";
import { applyMealHistory, buildMealHistory } from "../src/core/meal-history.js";

setTimeZone("Asia/Kolkata");
const date="2026-12-21";
const secret=Buffer.alloc(32,7).toString("base64");
const profile={reliable_from:"2026-12-01T00:00:00+05:30"};
const fakeKV=()=>{
  const data=new Map(), writes=[];
  return {data,writes,async get(k){return data.get(k)??null;},async put(k,v,opts){writes.push({k,v,opts});data.set(k,v);},
    async list({prefix}){return {keys:[...data.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})),list_complete:true};}};
};
const food=(name,time,kcal=100)=>({name:"nutrition/"+name,nutritionLog:{foodDisplayName:name,interval:{startTime:date+"T"+time+":00+05:30"},energy:{kcal},mealType:"SNACK"}});
const sleep=[{sleep:{interval:{endTime:date+"T05:30:00+05:30"},metadata:{mainSleep:true}}}];
function fixture({kv=fakeKV(),userId="test-one",records=[food("Toast","10:30"),food("Fruit","10:30")],sleepRows=sleep,workouts=[],down=false}={}) {
  const store=createMemoryStore({kv,secret,userId});
  const tools={}, configs={};
  const client={async getIdentity(){if(down)throw Error("revoked");return {};}, async listPoints(type){return type==="nutrition-log"?records:type==="sleep"?sleepRows:workouts;}};
  const server={registerTool(name,config,fn){tools[name]=fn;configs[name]=config;}};
  const getStore=()=>store;
  registerMemoryTools(server,{z,client,getStore,mealProfileJson:profile});
  registerTools(server,{z,client,getMemoryStore:getStore,mealProfileJson:profile});
  async function invoke(name,args={}) {
    const res=await tools[name](args);
    if(res.isError)return {error:res.content[0].text};
    return JSON.parse(res.content[0].text);
  }
  return {kv,store,records,invoke,configs};
}
const propose=(f,proposal)=>f.invoke("health_memory_preview",{action:"save",proposal});
const apply=(f,p,confirmed=true)=>f.invoke("health_memory_apply",{confirmation_token:p.confirmation_token,confirmed});
const analyze=f=>f.invoke("health_meal_analysis",{start_date:date,end_date:date,history_days:0});
const habit={type:"food_habit",food:"Toast",category:"morning_snack",start_time:"10:00",end_time:"11:00",effective_from:date};

test("proactive memory guidance is discoverable and a tentative weekend plan remains read-only until approved",async()=>{
  const f=fixture();
  const description=f.configs.health_memory_preview.description;
  assert.match(description,/Proactively offer to remember/);
  assert.match(description,/even if the user only informs you/);
  assert.match(description,/Clarify missing dates/);
  assert.match(description,/omit an uncertain workout plan/);
  assert.match(description,/explicit confirmation in a new user message/);
  assert.match(f.configs.health_meal_analysis.description,/proactively offer to remember it/);
  assert.match(f.configs.health_memory_get.description,/avoid offering to save information already stored/);
  for(const name of ["health_memory_get","health_memory_preview","health_memory_apply"]){
    assert.match(f.configs[name].description,/Baymax's memory/);
    assert.match(f.configs[name].description,/does not authorize saving to the AI client's memory/);
  }
  assert.match(f.configs.health_meal_analysis.description,/Baymax's memory, not the AI client's memory/);
  const localTools={};
  registerTools({registerTool(name,config){localTools[name]=config;}},{z,client:{}});
  assert.doesNotMatch(localTools.health_meal_analysis.description,/health_memory_preview/);

  // Synthetic structured proposal for a user-stated upcoming unusual routine.
  // No assumption of a workout break or already retrospective logging.
  const change={type:"day_override",start_date:"2027-01-10",end_date:"2027-01-12",
    lifestyle_context:{activities:["social_outings"],meal_schedule:"irregular",logging_expectation:"may_be_incomplete"}};
  const preview=await propose(f,change);
  assert.equal(preview.status,"preview_only");
  assert.deepEqual(preview.proposal,change);
  assert.equal(preview.requires_confirmation,true);
  assert.match(preview.note,/Baymax's memory/);
  assert.match(preview.note,/Nothing has been saved yet/);
  assert.equal(f.kv.writes.length,0);
  assert.deepEqual((await f.invoke("health_memory_get")).records,[]);
  assert.ok((await apply(f,preview,false)).error);
  assert.equal(f.kv.writes.length,0);
  const saved=await apply(f,preview);
  assert.equal(saved.status,"saved");
  assert.match(saved.note,/Baymax's memory/);
  const duplicate=await propose(f,change);
  assert.equal(duplicate.status,"already_saved");
  assert.equal(duplicate.requires_confirmation,false);
  assert.equal(duplicate.confirmation_token,undefined);
  assert.match(duplicate.note,/Baymax's memory/);
  assert.equal(f.kv.writes.length,1);
});

test("preview has no writes; apply requires confirmation, is account-bound and idempotent",async()=>{
  const f=fixture(), other=fixture({kv:f.kv,userId:"other"});
  const p=await propose(f,habit);
  assert.equal(p.status,"preview_only");assert.equal(f.kv.writes.length,0);
  assert.ok((await apply(f,p,false)).error);
  assert.ok((await apply(other,p)).error);
  assert.ok((await apply(f,{confirmation_token:p.confirmation_token.slice(0,-4)+"AAAA"})).error);
  assert.equal(f.kv.writes.length,0);
  assert.equal((await apply(f,p)).status,"saved");
  assert.equal(f.kv.writes.length,1);
  assert.equal((await apply(f,p)).status,"already_applied");
  assert.equal(f.kv.writes.length,1);
  assert.equal((await other.invoke("health_memory_get")).records.length,0);
  assert.equal((await f.invoke("health_memory_get")).records[0].food,"toast");
  assert.ok(!f.kv.writes[0].v.includes("toast"));
  assert.ok(!f.kv.writes[0].k.includes("test-one"));
  assert.equal(f.configs.health_memory_apply.annotations.readOnlyHint,false);
  assert.equal(f.configs.health_memory_preview.annotations.readOnlyHint,true);
  assert.equal(f.configs.health_meal_analysis.annotations.readOnlyHint,true);
  assert.equal(z.toJSONSchema(f.configs.health_memory_preview.inputSchema).type,"object");
});

test("correction is exact per entry, splits a meal, preserves totals and source timestamp",async()=>{
  const f=fixture(), first=await analyze(f);
  const meal=first.days[0].meals[0];
  assert.equal(meal.entries.length,2);
  const fruit=meal.entries.find(e=>e.food==="Fruit");
  const p=await propose(f,{type:"correction",date,category:"morning_snack",entry_refs:[fruit.memory_ref]});
  assert.equal(p.selected_entries[0].food,"Fruit");
  assert.equal((await apply(f,p)).status,"saved");
  const result=await analyze(f), day=result.days[0];
  assert.equal(day.meals.length,2);
  const corrected=day.meals.find(m=>m.classification_method==="user_confirmed");
  assert.equal(corrected.category,"morning_snack");
  assert.equal(corrected.entries[0].memory_ref,fruit.memory_ref);
  assert.equal(corrected.entries[0].timestamp,fruit.timestamp);
  assert.equal(day.totals.calories_kcal,200);
  assert.equal(day.categories.morning_snack.totals.calories_kcal,100);
  assert.equal(f.kv.writes.length,1);
});

test("group correction and overlap are single writes; deleting replacement does not revive prior label",async()=>{
  const f=fixture(), day=(await analyze(f)).days[0];
  const refs=day.meals[0].entries.map(e=>e.memory_ref);
  await apply(f,await propose(f,{type:"correction",date,entry_refs:refs,category:"lunch"}));
  assert.equal((await analyze(f)).days[0].meals[0].category,"lunch");
  const second=await apply(f,await propose(f,{type:"correction",date,entry_refs:[refs[0]],category:"morning_snack"}));
  assert.equal(second.records.length,2);
  const id=second.records.find(r=>r.category==="morning_snack").id;
  const del=await f.invoke("health_memory_preview",{action:"delete",scope:"day:"+date,id});
  assert.equal(f.kv.writes.length,2);
  await apply(f,del);
  const remaining=(await f.invoke("health_memory_get",{date})).records;
  assert.equal(remaining.length,1);assert.deepEqual(remaining[0].entry_refs,[refs[1]]);
  assert.equal(f.kv.writes.length,3);
});

test("source record changed or removed between preview and apply fails safely",async()=>{
  const f=fixture(), ref=(await analyze(f)).days[0].meals[0].entries[0].memory_ref;
  const p=await propose(f,{type:"correction",date,entry_refs:[ref],category:"lunch"});
  f.records[0].nutritionLog.energy.kcal=200;
  assert.ok((await apply(f,p)).error);
  assert.equal(f.kv.writes.length,0);
});

test("edited record after save reports unmatched correction, never silently matches",async()=>{
  const f=fixture(), ref=(await analyze(f)).days[0].meals[0].entries[0].memory_ref;
  await apply(f,await propose(f,{type:"correction",date,entry_refs:[ref],category:"lunch"}));
  f.records[0].nutritionLog.energy.kcal=200;
  const day=(await analyze(f)).days[0];
  assert.equal(day.memory.unmatched_correction_refs,1);
  assert.ok(day.meals.every(m=>m.classification_method!=="user_confirmed"));
  assert.equal(day.totals.calories_kcal,300);
});

test("identical duplicate source records have no selectable memory reference",async()=>{
  const r=food("Toast","10:30"), f=fixture({records:[r,structuredClone(r)]});
  const day=(await analyze(f)).days[0];
  assert.ok(day.meals[0].entries.every(e=>!e.memory_ref));
  assert.ok((await propose(f,{type:"correction",date,entry_refs:["a".repeat(64)],category:"lunch"})).error);
});

test("profile overrides are effective dated; protected settings and invalid windows rejected",async()=>{
  const f=fixture();
  const proposal={type:"profile",effective_from:date,settings:{office_days:[],lunch_start:"14:00",lunch_end:"16:00"}};
  assert.equal((await apply(f,await propose(f,proposal))).status,"saved");
  assert.equal((await analyze(f)).days[0].routine,"flexible");
  assert.ok((await propose(f,{type:"profile",effective_from:date,settings:{reliable_from:null}})).error);
  assert.ok((await propose(f,{type:"profile",effective_from:date,settings:{lunch_start:"23:00"}})).error);
  assert.equal((await f.invoke("health_memory_get")).records.length,1);
  const records=(await f.invoke("health_memory_get")).records;
  assert.equal(settingsForDate(records,profile,"2026-12-20").profile.lunch_start,"12:00");
  assert.equal(settingsForDate(records,profile,date).profile.lunch_start,"14:00");
});

test("date-only holiday and retrospective overrides apply without persisting to other dates",async()=>{
  const f=fixture();
  const p=await propose(f,{type:"day_override",start_date:date,end_date:date,day_type:"flexible",logging_mode:"retrospective"});
  await apply(f,p);
  const day=(await analyze(f)).days[0];
  assert.equal(day.routine,"flexible");
  assert.equal(day.classification_status,"user_reported_retrospective_logging");
  assert.equal(day.requires_confirmation,true);
  const settings=(await f.invoke("health_memory_get")).records;
  assert.equal(settingsForDate(settings,profile,"2026-12-22").dayType,undefined);
});

test("approved food habit applies only to matching food/time and remains an inference",async()=>{
  const f=fixture();
  await apply(f,await propose(f,habit));
  const day=(await analyze(f)).days[0];
  assert.equal(day.meals.find(m=>m.entries[0].food==="Toast").classification_method,"personal_preference");
  assert.equal(day.meals.find(m=>m.entries[0].food==="Fruit").category,"breakfast");
  assert.equal(day.totals.calories_kcal,200);
});

test("anomaly suggestions retain valid indices after confirmed correction",async()=>{
  const f=fixture({records:[food("A","22:00"),food("B","22:00"),food("C","22:00"),food("D","22:00"),food("E","22:00"),food("F","22:00")]});
  const first=(await analyze(f)).days[0];
  assert.equal(first.requires_confirmation,true);
  const ref=first.meals[0].entries[0].memory_ref;
  await apply(f,await propose(f,{type:"correction",date,entry_refs:[ref],category:"breakfast"}));
  const day=(await analyze(f)).days[0];
  assert.equal(day.reconstruction.suggestions.length,5);
  for(const s of day.reconstruction.suggestions){
    const r=s.original_entry_ref;
    assert.equal(day.meals[r.meal_index].entries[r.entry_index].memory_ref,s.memory_ref);
  }
  assert.equal(day.totals.calories_kcal,600);
  assert.equal(day.requires_confirmation,true);
});

test("stale concurrent preview is rejected; no-op duplicate does not write",async()=>{
  const f=fixture();
  const a=await propose(f,habit), b=await propose(f,{...habit,food:"Fruit"});
  await apply(f,a);
  assert.ok((await apply(f,b)).error);
  assert.equal((await propose(f,habit)).status,"already_saved");
  assert.equal(f.kv.writes.length,1);
});

test("deletion clears personal content and invalidates stale confirmation",async()=>{
  const f=fixture();
  const p=await propose(f,habit);
  await apply(f,p);
  const del=await f.invoke("health_memory_preview",{action:"delete_scope",scope:"settings"});
  assert.equal((await apply(f,del)).status,"saved");
  assert.equal((await f.invoke("health_memory_get")).records.length,0);
  assert.equal(f.kv.writes.at(-1).opts.expirationTtl,86400);
  assert.ok((await apply(f,p)).error);
});

test("expired preferences inactive, unsupported fields and invalid dates rejected",()=>{
  const records=[{...habit,id:crypto.randomUUID(),created_at:"2026-12-21T00:00:00Z",expires_on:"2026-12-21"}];
  assert.equal(settingsForDate(records,profile,"2026-12-22").habits.length,0);
  assert.throws(()=>validateMemoryProposal({...habit,free_text:"arbitrary transcript"}));
  assert.throws(()=>validateMemoryProposal({...habit,effective_from:"2026-02-30"}));
});

test("unavailable encrypted storage falls back to Phase 2 without writes",async()=>{
  const f=fixture();
  f.kv.get=async()=>{throw Error("KV down");};
  const result=await analyze(f);
  assert.equal(result.memory.status,"unavailable");
  assert.equal(result.days[0].meals[0].category,"breakfast");
  assert.equal(f.kv.writes.length,0);
});

test("revoked Google access blocks standalone memory reads and writes",async()=>{
  const f=fixture({down:true});
  assert.ok((await f.invoke("health_memory_get")).error);
  assert.ok((await propose(f,habit)).error);
  assert.equal(f.kv.writes.length,0);
});

test("habit updates supersede exact scopes and overlapping contradictory habits are rejected",async()=>{
  const f=fixture();
  await apply(f,await propose(f,habit));
  const revised={...habit,category:"breakfast"};
  assert.equal((await apply(f,await propose(f,revised))).status,"saved");
  const day=(await analyze(f)).days[0];
  assert.equal(day.meals.find(m=>m.entries[0].food==="Toast").category,"breakfast");
  const conflict=await propose(f,{...habit,category:"lunch",start_time:"10:15"});
  assert.match(conflict.error,/conflict/);
});

test("expired confirmation token cannot be applied",async()=>{
  const f=fixture(), p=await propose(f,habit);
  const now=Date.now;
  try {
    Date.now=()=>now()+6*60_000;
    assert.match((await apply(f,p)).error,/expired/i);
  } finally {Date.now=now;}
  assert.equal(f.kv.writes.length,0);
});

test("approved habit can suggest a category for retrospective logs without changing recorded totals",async()=>{
  const f=fixture({records:[food("Toast","22:00"),food("A","22:00"),food("B","22:00"),food("C","22:00"),food("D","22:00"),food("E","22:00")]});
  await apply(f,await propose(f,habit));
  const day=(await analyze(f)).days[0];
  const suggestion=day.reconstruction.suggestions.find(s=>s.food==="Toast");
  assert.equal(suggestion.suggested_category,"morning_snack");
  assert.equal(suggestion.classification_method,"personal_preference_inference");
  assert.equal(day.meals[0].category,"unclassified");
  assert.equal(day.totals.calories_kcal,600);
});

test("default local/core tool registration exposes no memory write tools",()=>{
  const names=[];
  registerTools({registerTool(name){names.push(name);}}, {client:{},z});
  assert.ok(!names.some(name=>name.startsWith("health_memory_")));
});

const breakContext={
  activities:["social_outings"],workout_plan:"break",meal_schedule:"irregular",logging_expectation:"may_be_incomplete",
};
const contextProposal=(context=breakContext)=>({type:"day_override",start_date:date,end_date:"2026-12-23",lifestyle_context:context});

test("temporary lifestyle preview requires confirmation and expires outside the inclusive date range",async()=>{
  const f=fixture();
  const p=await propose(f,contextProposal());
  assert.equal(p.status,"preview_only");
  assert.equal(f.kv.writes.length,0);
  assert.equal((await analyze(f)).days[0].lifestyle_context,undefined);
  await apply(f,p);
  const day=(await analyze(f)).days[0];
  assert.equal(day.routine,"flexible");
  assert.equal(day.classification_status,"no_batch_anomaly_detected");
  assert.equal(day.lifestyle_context.user_confirmed_plan.workout_plan,"break");
  assert.equal(day.lifestyle_context.workout_evidence,"no_qualifying_workout_recorded");
  assert.equal(day.logging_coverage.user_anticipated_possible_incomplete_logging,true);
  assert.equal(day.logging_coverage.status,"completeness_unknown");
  assert.equal(day.requires_confirmation,undefined);
  assert.equal(day.totals.calories_kcal,200);
  const saved=(await f.invoke("health_memory_get")).records;
  assert.equal(settingsForDate(saved,profile,"2026-12-20").lifestyleContext,undefined);
  assert.equal(settingsForDate(saved,profile,"2026-12-23").lifestyleContext.meal_schedule,"irregular");
  assert.equal(settingsForDate(saved,profile,"2026-12-24").lifestyleContext,undefined);
  assert.equal(f.kv.writes.length,1);
});

test("actual workout and sleep records override temporary plans; no invented wake time",async()=>{
  const workout={exercise:{interval:{startTime:date+"T07:00:00+05:30",endTime:date+"T08:30:00+05:30"},exerciseType:"WORKOUT"}};
  const f=fixture({workouts:[workout],sleepRows:[],records:[food("Toast","09:00")]});
  const p=await propose(f,contextProposal({...breakContext,wake_schedule:"later",expected_wake_window:{start:"09:00",end:"11:00"}}));
  await apply(f,p);
  const day=(await analyze(f)).days[0];
  assert.equal(day.wake_time,null);
  assert.equal(day.recorded_workouts.length,1);
  assert.equal(day.meals[0].workout_context,"post_workout");
  assert.equal(day.lifestyle_context.workout_evidence,"recorded_workout_despite_planned_break");
  assert.equal(day.lifestyle_context.user_confirmed_plan.expected_wake_window.start,"09:00");
});

test("irregular routine does not suppress structurally suspicious batch or explicit retrospective report",async()=>{
  const f=fixture({records:[food("A","22:00"),food("B","22:00"),food("C","22:00"),food("D","22:00"),food("E","22:00"),food("F","22:00")]});
  await apply(f,await propose(f,contextProposal()));
  const day=(await analyze(f)).days[0];
  assert.equal(day.classification_status,"possible_batch_logging");
  assert.equal(day.requires_confirmation,true);
  assert.equal(day.meals[0].category,"unclassified");
  assert.equal(day.totals.calories_kcal,600);
  const confirmed=await f.invoke("health_meal_analysis",{start_date:date,end_date:date,history_days:0,logging_mode:"retrospective"});
  assert.equal(confirmed.days[0].classification_status,"user_reported_retrospective_logging");
  assert.equal(f.kv.writes.length,1);
});

test("temporary lifestyle marked as atypical is excluded from recurring habit training",async()=>{
  const f=fixture({records:[food("Toast","08:00"),food("Rice","13:30"),food("Stew","20:30")]});
  const normal=await analyze(f);
  const hist=buildMealHistory(normal,{start:date,end:date});
  assert.equal(hist.cohorts.size,1);
  await apply(f,await propose(f,contextProposal()));
  const result=await analyze(f);
  const history=buildMealHistory(result,{start:date,end:date});
  assert.equal(history.cohorts.size,0);
  assert.equal(history.exclusions.temporary_lifestyle_context,1);
});

test("possible incomplete logging alone keeps historical evidence but disables sparse-day comparison",()=>{
  const history={range:["2026-12-01","2026-12-20"],exclusions:{},cohorts:new Map([["office:no_recorded_training",{
    days:["2026-12-07","2026-12-08","2026-12-09","2026-12-10","2026-12-11"],occasionCounts:[4,4,5,4,4],foods:new Map(),pairs:new Map(),
  }]])};
  const plan=validateMemoryProposal(contextProposal({logging_expectation:"may_be_incomplete"}));
  const p=mealProfile(profile);
  const settings=new Map([[date,settingsForDate([{...plan,id:crypto.randomUUID(),created_at:"2026-12-20T00:00:00Z"}],p,date)]]);
  const base=()=>analyzeMeals({nutrition:[food("Toast","10:30")],sleep,workouts:[],start:date,end:date,profile:p,settingsByDate:settings});
  const day=applyMealHistory(base(),{profile:p,history,settingsByDate:settings,totals:mealTotals}).days[0];
  assert.equal(day.historical_inference_status,"available");
  assert.equal(day.logging_coverage.status,"completeness_unknown");
  assert.equal(day.logging_coverage.comparable_historical_occasion_range,undefined);
  assert.equal(day.lifestyle_context.excluded_from_habit_learning,true);
});

test("lifestyle schema rejects arbitrary text, invented observations and future logging confirmation",async()=>{
  const f=fixture();
  for (const context of [{note:"arbitrary conversation"},{workout_completed:false},{activities:["travel","travel"]},{expected_wake_window:{start:"11:00",end:"09:00"}},{}]) {
    assert.throws(()=>validateMemoryProposal(contextProposal(context)));
    assert.ok((await propose(f,contextProposal(context))).error);
  }
  assert.ok((await propose(f,{...contextProposal(),start_date:"9999-01-01",end_date:"9999-01-01",logging_mode:"retrospective"})).error);
  assert.equal(f.kv.writes.length,0);
});

test("overlapping lifestyle plans can explicitly return to normal without changing baseline",()=>{
  const r=(context,start,end)=>({...contextProposal(context),start_date:start,end_date:end,id:crypto.randomUUID(),created_at:"2026-12-20T00:00:00Z"});
  const first=r({...breakContext,wake_schedule:"later",expected_wake_window:{start:"09:00",end:"10:00"}},date,"2026-12-23");
  const next=r({activities:[],meal_schedule:"usual",workout_plan:"usual",logging_expectation:"usual",wake_schedule:"usual",expected_wake_window:null},"2026-12-22","2026-12-23");
  assert.equal(settingsForDate([first,next],profile,date).lifestylePolicy.atypical_routine,true);
  const restored=settingsForDate([first,next],profile,"2026-12-22");
  assert.equal(restored.lifestylePolicy.atypical_routine,false);
  assert.equal(restored.lifestylePolicy.exclude_from_habit_learning,false);
  assert.equal(restored.dayType,undefined);
  assert.equal(restored.profile.reliable_from,profile.reliable_from);
});

test("atypical context disables normal cohort comparison even if the explicit routine is office",()=>{
  const history={range:["2026-12-01","2026-12-20"],exclusions:{},cohorts:new Map([["office:no_recorded_training",{
    days:["2026-12-07","2026-12-08","2026-12-09","2026-12-10","2026-12-11"],occasionCounts:[4,4,5,4,4],foods:new Map(),pairs:new Map(),
  }]])};
  const plan=validateMemoryProposal({...contextProposal({meal_schedule:"irregular"}),day_type:"office"});
  const p=mealProfile(profile), settings=new Map([[date,settingsForDate([{...plan,id:crypto.randomUUID(),created_at:"2026-12-20T00:00:00Z"}],p,date)]]);
  const base=analyzeMeals({nutrition:[food("Toast","10:30")],sleep,workouts:[],start:date,end:date,profile:p,settingsByDate:settings});
  const day=applyMealHistory(base,{profile:p,history,settingsByDate:settings,totals:mealTotals}).days[0];
  assert.equal(day.routine,"office");
  assert.equal(day.historical_inference_status,"temporary_atypical_routine");
  assert.equal(day.logging_coverage.similar_eligible_history_days,0);
  assert.equal(day.logging_coverage.status,"completeness_unknown");
});
