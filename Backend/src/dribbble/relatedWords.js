import { TOPIC_PHRASES, matchWords, topicWords } from "./dribbbleSearch.js";

/**
 * Related words for a topic, so the smaller galleries (v0, Lovable, SaaS
 * Landing Page) find designs for a business even when no template uses the
 * exact word: "restaurant" also finds "food" and "bistro" templates, "salon"
 * finds "beauty". Used both to search and to decide what is on topic.
 */
const RELATED = {
  restaurant: ["food", "bistro", "dining", "cafe", "menu", "chef", "kitchen", "dinner", "reservation", "cuisine"],
  watch: ["watches", "timepiece", "chronograph", "horology", "watchmaker"],
  cafe: ["coffee", "food", "restaurant"],
  coffee: ["cafe", "food", "restaurant"],
  bakery: ["food", "cake", "cafe", "pastry"],
  pizza: ["restaurant", "food"],
  burger: ["restaurant", "food"],
  food: ["restaurant", "cafe", "delivery"],
  bar: ["restaurant", "cocktail", "food"],
  catering: ["food", "restaurant", "event"],
  gym: ["fitness", "workout", "crossfit"],
  fitness: ["gym", "workout", "health"],
  yoga: ["fitness", "wellness", "studio"],
  dental: ["dentist", "clinic", "health"],
  dentist: ["dental", "clinic", "health"],
  clinic: ["health", "medical", "doctor"],
  doctor: ["health", "medical", "clinic"],
  hospital: ["health", "medical", "clinic"],
  pharmacy: ["health", "medical"],
  salon: ["beauty", "hair", "spa"],
  beauty: ["salon", "spa", "cosmetics"],
  skincare: ["skin", "beauty", "cosmetics", "serum", "cream", "lotion", "spa", "wellness"],
  cosmetics: ["beauty", "makeup", "skincare", "skin"],
  spa: ["wellness", "beauty", "salon"],
  school: ["education", "academy", "course"],
  academy: ["education", "school", "course"],
  university: ["education", "college", "school"],
  education: ["school", "course", "learning"],
  daycare: ["preschool", "kids", "school"],
  real: ["property", "homes", "realtor"],
  estate: ["property", "homes", "realtor"],
  property: ["real estate", "homes", "realtor"],
  hotel: ["travel", "resort", "booking"],
  travel: ["tour", "hotel", "booking"],
  phone: ["smartphone", "electronics", "gadget"],
  mobile: ["phone", "smartphone", "electronics"],
  electronics: ["gadget", "tech"],
  clothing: ["fashion", "apparel"],
  fashion: ["clothing", "apparel"],
  jewellery: ["jewelry", "fashion"],
  jewelry: ["jewellery", "fashion"],
  car: ["automotive", "rental", "dealer"],
  wedding: ["event", "photography", "planner"],
  event: ["conference", "meetup", "tickets"],
  photographer: ["photography", "portfolio"],
  photography: ["portfolio", "photographer"],
  law: ["lawyer", "legal", "attorney"],
  lawyer: ["legal", "law", "attorney"],
  agency: ["marketing", "studio", "creative"],
  saas: ["software", "startup", "productivity"],
  productivity: ["saas", "collaboration", "startup"],
  analytics: ["data", "saas", "dashboard"],
  hosting: ["cloud", "server", "saas"],
  cloud: ["hosting", "saas", "software"],
  coaching: ["coach", "fitness", "mentoring"],
  marketing: ["agency", "digital", "seo"],
  construction: ["builder", "architecture", "contractor"],
  architect: ["architecture", "interior", "studio"],
  interior: ["design", "architecture", "furniture", "home", "room", "decor", "living", "house", "kitchen", "bedroom", "bathroom"],
  pet: ["dog", "vet", "kennel"],
  vet: ["pet", "dog", "clinic"],
  music: ["artist", "band", "concert"],
  church: ["community", "nonprofit"],
  charity: ["nonprofit", "donation"],
  bank: ["finance", "fintech", "banking"],
  finance: ["fintech", "banking", "accounting"],
};

// Words that only mean something together.
const PHRASES = TOPIC_PHRASES;
const PHRASE_RELATED = {
  "project management": ["productivity", "saas", "collaboration"],
  "time tracking": ["productivity", "saas"],
  "web hosting": ["hosting", "cloud", "saas"],
  "food delivery": ["food", "delivery", "restaurant"],
  "interior design": ["interior", "architecture", "furniture", "home", "room", "decor", "living", "house", "kitchen", "bedroom", "bathroom"],
  "personal training": ["fitness", "gym", "coaching"],
  "digital marketing": ["marketing", "agency", "seo"],
  "event planning": ["event", "wedding", "planner"],
  "social media": ["marketing", "agency", "creator"],
  "fitness coaching": ["fitness", "coaching", "gym"],
};

/** Whether a word or phrase is a topic this file knows (so it's safe to search on its own). */
export function isKnownTopic(topic) {
  return Object.hasOwn(RELATED, topic) || Object.hasOwn(PHRASE_RELATED, topic);
}

/** A known topic's related words ("project management" -> productivity, saas…). */
export function relatedTo(topic) {
  return PHRASE_RELATED[topic] ?? RELATED[topic] ?? [];
}

/** The topic itself, with phrases kept together ("real estate website" -> ["real estate"]). */
export function topicList(query) {
  let topics = matchWords(query).length ? matchWords(query) : topicWords(query);
  for (const [a, b] of PHRASES) {
    const i = topics.indexOf(a);
    if (i >= 0 && topics[i + 1] === b) topics = [...topics.slice(0, i), `${a} ${b}`, ...topics.slice(i + 2)];
  }
  return topics;
}

/** The topic words, then related words, without repeats ("bakery website" -> ["bakery", "cake", "pastry", …]). */
export function searchWords(query, { max = 5 } = {}) {
  const topics = topicList(query);
  const out = [...topics];
  for (const word of topics) for (const part of [word, ...word.split(" ")]) for (const related of PHRASE_RELATED[part] ?? RELATED[part] ?? []) if (!out.includes(related)) out.push(related);
  return out.slice(0, max);
}

/** Whether `text` mentions `word` as a whole word (plural allowed): "cafe" matches "cafes", "real" never matches "realtime". */
export function mentions(text, word) {
  const pattern = String(word).trim().split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s-]+");
  return new RegExp(`\\b${pattern}(s|es)?\\b`, "i").test(String(text ?? ""));
}

/** Whether `text` is about the topic of `query` itself (whole words). */
export function isAboutExact(text, query) {
  return topicList(query).some((word) => mentions(text, word));
}

/** Whether `text` is about the topic of `query` or one of its related words (whole words). */
export function isAboutRelated(text, query) {
  return searchWords(query).some((word) => mentions(text, word));
}
