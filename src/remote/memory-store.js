// Authenticated, per-account encrypted KV buckets. Google OAuth credentials are
// neither accepted nor written by this store. Web Crypto works in Workers/Node.
import { validDate, validId, validateMemoryProposal, validateSettingsTimeline, validateHabitConflict } from "../core/meal-memory.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2,"0")).join("");
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const unb64 = value => Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")), c=>c.charCodeAt(0));
const scopeValid = scope => scope === "settings" || (typeof scope === "string" && scope.startsWith("day:") && validDate(scope.slice(4)));
const MAX_BYTES = 512 * 1024;
const TOKEN_MS = 5 * 60_000;
const safeJSON = v => JSON.stringify(v, (_, x) => x && typeof x === "object" && !Array.isArray(x) ?
  Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])) : x);

export async function createMemoryStore({ kv, secret, userId }) {
  if (!kv || typeof secret !== "string" || !userId) throw Error("Memory is not configured.");
  let root;
  try { root = unb64(secret.trim()); } catch { throw Error("Memory encryption secret is invalid."); }
  if (root.length !== 32) throw Error("Memory encryption secret must decode to 32 bytes.");
  const master = await crypto.subtle.importKey("raw", root, {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const sign = (key, value) => crypto.subtle.sign("HMAC",key,encoder.encode(value));
  const account = hex(await sign(master, "baymax/account/v1:" + userId));
  const encryptionKey = await crypto.subtle.importKey("raw", await sign(master, "baymax/encryption/v1:" + account), "AES-GCM", false, ["encrypt","decrypt"]);
  const refKey = await crypto.subtle.importKey("raw", await sign(master,"baymax/reference/v1:"+account), {name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const prefix = "baymax:v1:" + account + ":";
  async function encrypt(value, aad) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encoder.encode(aad)},encryptionKey,encoder.encode(JSON.stringify(value)));
    // Avoid spreading large ciphertext into a single call stack.
    const bytes = new Uint8Array(ciphertext);
    let str = ""; for (let i=0;i<bytes.length;i+=8192) str += String.fromCharCode(...bytes.subarray(i,i+8192));
    return b64(iv) + "." + btoa(str).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
  }
  async function decrypt(payload, aad) {
    try {
      const parts = payload.split(".");
      if (parts.length !== 2) throw Error();
      const [iv,cipher] = parts.map(unb64);
      if (iv.length !== 12) throw Error();
      return JSON.parse(decoder.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:encoder.encode(aad)},encryptionKey,cipher)));
    } catch { throw Error("Memory could not be authenticated or decrypted."); }
  }
  function key(scope) {
    if (!scopeValid(scope)) throw Error("Invalid memory scope.");
    return prefix + scope;
  }
  async function read(scope) {
    const k = key(scope), value = await kv.get(k);
    if (value === null || value === undefined) return { revision: null, records: [] };
    const doc = await decrypt(value,k);
    if (!validId(doc.revision) || !Array.isArray(doc.records)) throw Error("Invalid memory data.");
    return doc;
  }
  async function save(scope, doc) {
    const json = JSON.stringify(doc);
    if (encoder.encode(json).length > MAX_BYTES) throw Error("Memory scope size limit reached. Remove obsolete entries before saving.");
    const k = key(scope);
    // Empty document retains only a revision briefly, preventing replay of an
    // already-approved old change after deletion. No personal values remain.
    await kv.put(k, await encrypt(doc,k), doc.records.length ? {} : {expirationTtl: 86400});
  }
  async function tagNutrition(points) {
    const refs = await Promise.all(points.map(async p => p?.nutritionLog ?
      hex(await sign(refKey, safeJSON([p.name ?? null, p.nutritionLog]))) : null));
    const counts = new Map();
    for (const ref of refs) if (ref) counts.set(ref,(counts.get(ref)||0)+1);
    return points.map((p,i) => {
      if (!p) return p;
      const {memory_ref:ignored,...point}=p;
      return refs[i] && counts.get(refs[i])===1 ? {...point,memory_ref:refs[i]} : point;
    });
  }
  async function listDates(cursor) {
    const p = prefix + "day:";
    const page = await kv.list({prefix:p,limit:100,...(cursor ? {cursor} : {})});
    return { dates: page.keys.map(k=>k.name).filter(k=>k.startsWith(p)&&validDate(k.slice(p.length))).map(k=>k.slice(p.length)),
      ...(page.list_complete ? {} : {next_cursor:page.cursor}) };
  }
  async function proposalToken(plan) {
    return encrypt({...plan,expires_at:Date.now()+TOKEN_MS},prefix+"approval");
  }
  async function openToken(token) {
    if (typeof token !== "string" || token.length>100000) throw Error("Invalid confirmation token.");
    const plan = await decrypt(token,prefix+"approval");
    if (!Number.isFinite(plan.expires_at) || plan.expires_at < Date.now() || !scopeValid(plan.scope) || !validId(plan.revision)) throw Error("Confirmation expired or invalid. Prepare a new preview.");
    return plan;
  }
  return { read, save, tagNutrition, listDates, proposalToken, openToken };
}

export function scopeFor(proposal) {
  return proposal.type === "correction" ? "day:" + proposal.date : "settings";
}

/** Compute one bucket update. Corrections replace only the overlapping entry
 * references, never reactivating an old correction if the new one is deleted. */
export function planMemoryChange(current, plan, baseline) {
  let records = structuredClone(current.records);
  const before = structuredClone(records);
  if (plan.action === "delete") {
    if (!records.some(r=>r.id===plan.id)) throw Error("Memory not found. Refresh the memory list.");
    records = records.filter(r=>r.id!==plan.id);
  } else if (plan.action === "delete_scope") {
    if (!records.length) return {records,changed:false};
    records=[];
  } else if (plan.action === "save") {
    const value = validateMemoryProposal(plan.proposal);
    if (scopeFor(value)!==plan.scope) throw Error("Memory scope mismatch.");
    validateHabitConflict(records,value);
    if (value.type === "correction") {
      const refs = new Set(value.entry_refs);
      records = records.map(r=>({...r,entry_refs:r.entry_refs.filter(ref=>!refs.has(ref))})).filter(r=>r.entry_refs.length);
    }
    // Repeat exact same preference/correction is a no-op (no unnecessary write).
    const latest = before.filter(r=>r.type===value.type).at(-1);
    const same = (value.type==="correction" ? before : latest ? [latest] : []).find(r=>safeJSON(Object.fromEntries(Object.entries(r).filter(([k])=>!["id","created_at"].includes(k))))===safeJSON(value));
    if (same) return {records:before, changed:false};
    records.push({...value,id:plan.revision,created_at:plan.created_at});
  } else throw Error("Unsupported memory action.");
  if (plan.scope==="settings") validateSettingsTimeline(records,baseline);
  return { records, changed:true };
}
