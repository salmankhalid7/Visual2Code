/**
 * Before a build, one short AI call picks what would make this site better,
 * so the owner doesn't have to: skills (design guidance from the workspace's
 * library or the recommended list) and, for React sites, real components from
 * open-source libraries (componentLibrary.js). Picking nothing is fine.
 * A failed or unreadable answer just means nothing extra: it never stops a
 * build.
 */

export const MAX_AUTO_SKILLS = 3;
export const MAX_AUTO_COMPONENTS = { new: 4, edit: 2 };

const SYSTEM = `You help a website builder plan one build. You get the owner's request and two menus: skills (written design guidance the builder can follow) and components (ready-made, animated React parts from open-source libraries that get installed into the site).

Pick only what would clearly make THIS site better for THIS request. Picking nothing is often right, especially for small edits (text, a phone number, a colour).

Skills: at most ${MAX_AUTO_SKILLS}. Prefer ones that match the kind of site and the look asked for. At most one general "avoid AI-looking design" skill (they overlap). Don't pick skills whose subject has nothing to do with this request.

Components: for a new site at most ${MAX_AUTO_COMPONENTS.new}, for an edit at most ${MAX_AUTO_COMPONENTS.edit}, and only when the request needs that kind of part (a hero, pricing, FAQ, testimonials, a chart, a tasteful text or background effect…). They must suit the business: no playful effects for a law firm, no charts for a bakery unless asked. One component per role (not two heroes). Never pick chat or AI-assistant parts for an ordinary website.

Answer with JSON only, no other text:
{"skills": ["<ref>", …], "components": ["<id>", …], "why": "<one short sentence>"}`;

const line = (text, max) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** The planner's request. */
export function planContent({ prompt, edit, siteInfo, skills, components }) {
  const skillMenu = skills.length
    ? skills.map((skill) => `${skill.ref} | ${line(skill.title, 40)}: ${line(skill.description, 160)}`).join("\n")
    : "(none)";
  const componentMenu = components.length
    ? components.map((component) => `${component.id} | ${line(component.title, 40)}: ${line(component.description, 100)}`).join("\n")
    : "(none: this site's technology can't use them)";
  return [{
    type: "text",
    text: `${edit ? "An edit to an existing site." : "A new site."}${siteInfo ? `\nAbout the site: ${line(siteInfo, 300)}` : ""}

The owner's request:
${line(prompt, 3000) || "(no words: built from reference images)"}

Skills menu (ref | title: when to use):
${skillMenu}

Components menu (id | title: what it is):
${componentMenu}`,
  }];
}

/** Reads the planner's answer, keeping only refs and ids from the menus. */
export function parsePlan(text, { skills, components, edit }) {
  const empty = { skills: [], components: [], why: null };
  const match = /\{[\s\S]*\}/.exec(String(text ?? ""));
  if (!match) return empty;
  let value;
  try {
    value = JSON.parse(match[0]);
  } catch {
    return empty;
  }
  const skillRefs = new Set(skills.map((skill) => skill.ref));
  const componentIds = new Set(components.map((component) => component.id));
  const pick = (list, allowed, max) => [...new Set(Array.isArray(list) ? list.filter((item) => typeof item === "string" && allowed.has(item)) : [])].slice(0, max);
  return {
    skills: pick(value.skills, skillRefs, MAX_AUTO_SKILLS),
    components: pick(value.components, componentIds, edit ? MAX_AUTO_COMPONENTS.edit : MAX_AUTO_COMPONENTS.new),
    why: typeof value.why === "string" ? value.why.slice(0, 200) : null,
  };
}

/**
 * Returns { skills: [refs], components: [ids], why }. `onCall` records the
 * call's cost (see pipeline.js).
 */
export async function planBuild({ provider, prompt, edit = false, siteInfo = "", skills = [], components = [], signal, onCall = async () => {} }) {
  const empty = { skills: [], components: [], why: null };
  if (!skills.length && !components.length) return empty;
  const startedAt = Date.now();
  let output;
  try {
    output = await provider.generate({
      system: SYSTEM,
      content: planContent({ prompt, edit, siteInfo, skills, components }),
      purpose: "plan_build",
      // Room for thinking models to think first; the answer itself is short.
      maxTokens: 4000,
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return empty;
  }
  await onCall({ purpose: "plan_build", model: output.model, usage: output.usage ?? {}, durationMs: Date.now() - startedAt });
  return parsePlan(output.text, { skills, components, edit });
}
