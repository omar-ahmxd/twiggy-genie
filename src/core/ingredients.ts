/*
 * The menu lists seven allergens and nothing else. Somebody who cannot eat chickpeas, rice or red meat needs more: the
 * usual ingredients of each dish. There are 46 dishes (sizes and combos share a base name), so the table is written
 * by hand, from the usual recipe, and errs towards "it has it": a food that a common version of the dish uses is in.
 *
 * The seven allergens stay the job of the dish row. This table never decides about them, and adds to them only.
 * A food that the table does not know at all cannot be checked, and says so: `foodInDish` returns "unknown".
 */

/** Words people use, to one name. Plurals are handled below. */
const ALIASES: Record<string, string> = {
  chickpea: "chickpea", "chick pea": "chickpea", chana: "chickpea", channa: "chickpea", chole: "chickpea", chhole: "chickpea", garbanzo: "chickpea",
  "garbanzo bean": "chickpea", besan: "chickpea", "gram flour": "chickpea", gram: "chickpea", "bengal gram": "chickpea", sev: "chickpea", boondi: "chickpea", kabuli: "chickpea",
  rice: "rice", chawal: "rice", chaawal: "rice", "puffed rice": "rice", murmura: "rice", poha: "rice", "basmati": "rice",
  chicken: "chicken", poultry: "chicken", murgh: "chicken", murg: "chicken", "white meat": "chicken",
  mutton: "mutton", lamb: "mutton", goat: "mutton", "red meat": "mutton", gosht: "mutton",
  fish: "fish", machli: "fish", machhli: "fish", meen: "fish",
  potato: "potato", aloo: "potato", alu: "potato", batata: "potato",
  onion: "onion", pyaz: "onion", pyaaz: "onion", kanda: "onion", "spring onion": "onion", scallion: "onion", shallot: "onion",
  garlic: "garlic", lehsun: "garlic", lahsun: "garlic", lasun: "garlic",
  ginger: "ginger", adrak: "ginger",
  chilli: "chilli", chili: "chilli", "chilli pepper": "chilli", mirch: "chilli", "green chilli": "chilli", "red chilli": "chilli",
  tomato: "tomato", tamatar: "tomato", ketchup: "tomato",
  lentil: "lentil", urad: "lentil", moong: "lentil", mung: "lentil", toor: "lentil", masoor: "lentil", sprout: "lentil",
  bean: "beans", beans: "beans", rajma: "beans", "kidney bean": "beans", "green bean": "beans",
  pea: "peas", peas: "peas", matar: "peas", mattar: "peas",
  corn: "corn", maize: "corn", cornflour: "corn", cornstarch: "corn", makka: "corn", "sweet corn": "corn",
  capsicum: "capsicum", "bell pepper": "capsicum", "shimla mirch": "capsicum",
  cabbage: "cabbage", patta: "cabbage", carrot: "carrot", gajar: "carrot", cauliflower: "cauliflower", gobi: "cauliflower", gobhi: "cauliflower",
  eggplant: "eggplant", brinjal: "eggplant", baingan: "eggplant", aubergine: "eggplant",
  mushroom: "mushroom", coconut: "coconut", nariyal: "coconut", sesame: "sesame", til: "sesame", mustard: "mustard", sarson: "mustard", rai: "mustard",
  tamarind: "tamarind", imli: "tamarind", jaggery: "jaggery", gur: "jaggery", sugar: "sugar", cheeni: "sugar", honey: "honey",
  chocolate: "cocoa", cocoa: "cocoa", vanilla: "vanilla", yeast: "yeast", vinegar: "vinegar", msg: "msg", "monosodium glutamate": "msg",
  coriander: "coriander", dhania: "coriander", cilantro: "coriander", cumin: "cumin", jeera: "cumin", mint: "mint", pudina: "mint",
  "curry leaf": "curry leaf", "curry leaves": "curry leaf", kadipatta: "curry leaf", fenugreek: "fenugreek", methi: "fenugreek",
  cardamom: "cardamom", elaichi: "cardamom", saffron: "saffron", kesar: "saffron", fennel: "fennel", saunf: "fennel",
  "black pepper": "black pepper", "kali mirch": "black pepper", asafoetida: "asafoetida", hing: "asafoetida", turmeric: "turmeric", haldi: "turmeric",
  lemon: "lemon", lime: "lemon", nimbu: "lemon", cucumber: "cucumber", kheera: "cucumber", lettuce: "lettuce",
  banana: "fruit", apple: "fruit", grape: "fruit", pomegranate: "fruit", anar: "fruit", date: "fruit", khajur: "fruit",
  millet: "millet", bajra: "millet", jowar: "millet", ragi: "millet", quinoa: "quinoa", "poppy seed": "poppy seed", khus: "poppy seed", "rose water": "rose water",
  "olive oil": "olive", olive: "olive", pork: "pork", beef: "beef", pumpkin: "pumpkin", okra: "okra", bhindi: "okra", drumstick: "drumstick",
  semolina: "semolina", rava: "semolina", sooji: "semolina", suji: "semolina",
  paneer: "paneer", yogurt: "yogurt", yoghurt: "yogurt", curd: "yogurt", dahi: "yogurt", butter: "butter", ghee: "ghee", cream: "cream", malai: "cream",
};

/** Foods that stand for a group of others. */
const GROUPS: Record<string, string[]> = {
  meat: ["chicken", "mutton", "pork", "beef"], "non veg": ["chicken", "mutton", "fish", "pork", "beef"], nonveg: ["chicken", "mutton", "fish", "pork", "beef"],
  seafood: ["fish"], spice: ["chilli"], nightshade: ["potato", "tomato", "chilli", "capsicum", "eggplant"],
  allium: ["onion", "garlic"],
  // "Pepper" is as often the bell pepper or the chilli as the black one. Pulses and legumes take in peanut and soy too.
  pepper: ["black pepper", "capsicum", "chilli"],
  pulse: ["lentil", "chickpea", "beans", "peas", "peanut", "soy sauce"], legume: ["lentil", "chickpea", "beans", "peas", "peanut", "soy sauce"],
  // Chana dal is a dal, and besan is made from it.
  dal: ["lentil", "chickpea"], daal: ["lentil", "chickpea"],
  // Dried mango (amchur) is in many spice mixes. A dish that holds an unnamed fruit may hold mango.
  mango: ["mango", "fruit"], amchur: ["mango"], aam: ["mango", "fruit"], fruit: ["fruit", "mango"], vegetable: ["potato", "onion", "tomato", "peas", "carrot", "beans", "cabbage", "capsicum", "cauliflower", "eggplant", "corn"],
};

const MASALA = ["onion", "tomato", "garlic", "ginger", "chilli", "coriander", "cumin", "turmeric", "black pepper", "cardamom"]; // with garam masala
const SOUTH = ["mustard", "curry leaf", "chilli", "asafoetida", "turmeric"];
const CHUTNEY = ["coconut", "chickpea", "chilli", "mustard", "curry leaf", "tamarind", "garlic", "ginger"]; // coconut chutney with roasted chana dal
const SAMBAR = ["lentil", "tamarind", "cumin", "potato", "jaggery", "tomato", "onion", "drumstick", "pumpkin", "eggplant", "okra", "carrot", "fenugreek", "coriander", ...SOUTH];
const BIRYANI = ["rice", "yogurt", "onion", "tomato", "garlic", "ginger", "chilli", "mint", "coriander", "saffron", "cardamom", "ghee", "lemon", "fennel", "black pepper", "cumin"];
const INDO_CHINESE = ["soy sauce", "garlic", "ginger", "onion", "chilli", "vinegar", "msg", "capsicum", "cabbage", "carrot", "sugar", "black pepper", "sesame", "tomato", "beans"]; // sesame oil, ketchup
const PAV = ["wheat", "yeast", "butter", "sugar"];
const CHAAT = ["onion", "tomato", "potato", "coriander", "mint", "chilli", "tamarind", "jaggery", "sugar", "lemon", "cumin", "garlic", "ginger", "mango"]; // chaat masala has amchur

/** The usual ingredients of each dish, by base name. Inclusive on purpose. */
export const INGREDIENTS: Record<string, string[]> = {
  "Aloo Paratha": ["wheat", "potato", "mango", "ghee", "butter", "yogurt", "fenugreek", ...MASALA],
  "Bhel Puri": ["rice", "chickpea", "wheat", "peanut", "fruit", ...CHAAT],
  "Butter Chicken": ["chicken", "butter", "cream", "yogurt", "cashew", "fenugreek", "honey", "sugar", "lemon", "cardamom", ...MASALA],
  "Chettinad Chicken": ["chicken", "coconut", "black pepper", "fennel", "poppy seed", "cardamom", ...MASALA, ...SOUTH],
  "Chicken Kathi Roll": ["chicken", "egg", "wheat", "capsicum", "lemon", "yogurt", "vinegar", "mint", ...MASALA],
  "Chilli Paneer": ["paneer", "corn", "wheat", "spring onion", ...INDO_CHINESE, "tomato"],
  "Chocolate Brownie": ["cocoa", "wheat", "egg", "butter", "sugar", "vanilla", "walnut"],
  "Chole Bhature": ["chickpea", "wheat", "semolina", "yogurt", "yeast", "sugar", "fruit", "fenugreek", "lemon", ...MASALA],
  "Crab Masala": ["crab", "coconut", "tamarind", "fennel", "black pepper", ...MASALA, ...SOUTH],
  Dabeli: ["potato", "chickpea", "sesame", "peanut", "fruit", "coconut", "tamarind", "jaggery", "fennel", ...PAV, ...MASALA],
  "Dal Makhani": ["lentil", "beans", "butter", "cream", "fenugreek", ...MASALA],
  "Egg Biryani": ["egg", ...BIRYANI],
  "Egg Fried Rice": ["egg", "rice", "spring onion", "beans", "peas", "corn", ...INDO_CHINESE],
  "Fish Fry": ["fish", "rice", "corn", "chickpea", "semolina", "wheat", "lemon", "vinegar", ...MASALA, ...SOUTH],
  "Fruit Custard": ["milk", "corn", "sugar", "fruit", "vanilla", "cardamom"],
  "Grilled Chicken Bowl": ["chicken", "rice", "beans", "corn", "capsicum", "lettuce", "cucumber", "lemon", "yogurt", "olive", "honey", "black pepper", ...MASALA],
  "Gulab Jamun": ["milk", "wheat", "semolina", "sugar", "cardamom", "ghee", "saffron", "rose water"],
  "Hyderabadi Chicken Biryani": ["chicken", ...BIRYANI],
  "Idli Sambar": ["rice", "lentil", "fenugreek", ...SAMBAR, ...CHUTNEY],
  "Jeera Rice": ["rice", "cumin", "ghee", "onion", "coriander", "cardamom"],
  "Kadai Paneer": ["paneer", "capsicum", "cream", "butter", "cashew", "fenugreek", ...MASALA],
  "Kung Pao Chicken": ["chicken", "peanut", "wheat", "sesame", "corn", "spring onion", ...INDO_CHINESE],
  "Lemon Rice": ["rice", "lemon", "peanut", "chickpea", "lentil", "cashew", "ginger", ...SOUTH],
  "Masala Dosa": ["rice", "lentil", "potato", "onion", "ginger", "fenugreek", "coriander", ...SOUTH, ...CHUTNEY, ...SAMBAR],
  "Medu Vada": ["lentil", "rice", "onion", "ginger", "black pepper", "coconut", ...SOUTH, ...CHUTNEY, ...SAMBAR],
  "Millet Khichdi": ["millet", "lentil", "rice", "ghee", "peas", "carrot", "beans", "potato", "asafoetida", ...MASALA],
  "Mutton Biryani": ["mutton", ...BIRYANI],
  "Mysore Masala Dosa": ["rice", "lentil", "potato", "onion", "ginger", "fenugreek", "coriander", "butter", ...SOUTH, ...CHUTNEY, ...SAMBAR],
  "Paneer Biryani": ["paneer", "cashew", "peas", "capsicum", ...BIRYANI],
  "Paneer Butter Masala": ["paneer", "butter", "cream", "cashew", "sugar", "fenugreek", "cardamom", ...MASALA],
  "Paneer Tikka Salad": ["paneer", "yogurt", "chickpea", "capsicum", "cucumber", "lettuce", "lemon", "mustard", ...MASALA],
  "Pani Puri": ["wheat", "semolina", "potato", "chickpea", "peas", "lentil", ...CHAAT],
  "Pav Bhaji": ["potato", "mango", "peas", "cauliflower", "carrot", "capsicum", "lemon", ...PAV, ...MASALA],
  "Peanut Chikki": ["peanut", "jaggery", "sugar", "ghee"],
  "Prawn Curry": ["prawn", "coconut", "tamarind", ...MASALA, ...SOUTH],
  "Quinoa Salad": ["quinoa", "chickpea", "cucumber", "tomato", "onion", "capsicum", "corn", "lemon", "olive", "honey", "almond", "walnut", "coriander", "mint", "black pepper", "garlic", "chilli"],
  Rasmalai: ["milk", "sugar", "saffron", "cardamom", "pistachio", "almond", "lemon"],
  "Rava Upma": ["semolina", "wheat", "onion", "ginger", "cashew", "chickpea", "lentil", "peas", "carrot", "ghee", "coconut", "lemon", "coriander", ...SOUTH],
  "Rogan Josh": ["mutton", "yogurt", "mustard", "fennel", "cardamom", "asafoetida", ...MASALA],
  "Schezwan Fried Rice": ["rice", "beans", "spring onion", ...INDO_CHINESE],
  "Sprouts Chaat": ["lentil", "chickpea", "cucumber", "fruit", ...CHAAT],
  "Vada Pav": ["potato", "chickpea", "peanut", "sesame", "coconut", "tamarind", ...PAV, ...MASALA, ...SOUTH],
  "Veg Dum Biryani": ["carrot", "beans", "peas", "potato", "cauliflower", "cashew", ...BIRYANI],
  "Veg Hakka Noodles": ["wheat", "spring onion", ...INDO_CHINESE],
  "Veg Manchurian": ["corn", "wheat", "spring onion", ...INDO_CHINESE],
  // A thali changes from day to day and from place to place. It has nearly every vegetarian food in it.
  "Veg Thali": ["rice", "wheat", "lentil", "chickpea", "beans", "potato", "peas", "cauliflower", "eggplant", "okra", "carrot", "cabbage", "pumpkin", "paneer", "yogurt", "ghee",
    "butter", "milk", "sugar", "jaggery", "semolina", "coconut", "mustard", "sesame", "fenugreek", "tamarind", "lemon", "cucumber", "corn", "capsicum", "mint", "curry leaf",
    "asafoetida", "cardamom", "fennel", "black pepper", "spring onion", ...MASALA],
};

/** Words that name a form of a food, not another food. */
const FORMS = new Set(["flour", "atta", "powder", "paste", "oil", "seed", "sauce", "milk", "dal", "daal", "leaf", "leave", "water", "juice", "chutney", "masala", "puree", "stock", "bit", "piece"]);
const norm = (text: string) => text.toLowerCase().replace(/[_-]+/g, " ").replace(/[^a-z ]+/g, "").replace(/\s+/g, " ").trim();
const singular = (w: string) => (w.endsWith("ies") && w.length > 4 ? `${w.slice(0, -3)}y` : w.endsWith("oes") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const canonicalOf = (word: string): string[] | null => {
  if (Object.hasOwn(GROUPS, word)) return GROUPS[word];
  return Object.hasOwn(ALIASES, word) ? [ALIASES[word]] : null;
};

/** The foods of the table that these words name, or null if the table does not know them. "Chick peas" is chickpea. */
const named = new Map<string, string[] | null>();
export function foodsNamed(text: string): string[] | null {
  if (named.size > 5_000) named.clear(); // user text reaches here, so the memo must not grow without end
  if (!named.has(text)) named.set(text, readFood(text));
  return named.get(text)!;
}
function readFood(text: string): string[] | null {
  const t = norm(text).replace(/\b(the|a|an|any|some)\b/g, "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  const whole = singular(t);
  const direct = canonicalOf(t) ?? canonicalOf(whole) ?? canonicalOf(t.split(" ").map(singular).join(" "));
  if (direct) return direct;
  // "Chickpea flour", "garlic paste", "coconut milk": a form of one food is that food.
  const words = t.split(" ").map(singular);
  if (words.length > 1 && FORMS.has(words.at(-1)!)) return foodsNamed(words.slice(0, -1).join(" "));
  return null;
}

/** "Mysore Masala Dosa (Large)" -> "Mysore Masala Dosa". */
const base = (name: string) => name.replace(/\s*\(.*\)\s*$/, "").trim();
// A dish lists foods, never groups: its "mango" must not count as every fruit.
const BY_BASE = new Map(Object.entries(INGREDIENTS).map(([k, v]) => [k.toLowerCase(), new Set(v.map((f) => (Object.hasOwn(ALIASES, f) ? ALIASES[f] : norm(f))))]));
export const knowsDish = (name: string) => BY_BASE.has(base(name).toLowerCase());

/**
 * Does this dish usually hold this food? "yes", "no", or "unknown" when the table does not know the food or the dish.
 * The caller treats "unknown" as not checked, never as safe.
 */
export function foodInDish(food: string, dishName: string): "yes" | "no" | "unknown" {
  const foods = foodsNamed(food);
  const has = BY_BASE.get(base(dishName).toLowerCase());
  if (!foods || !has) return "unknown";
  return foods.some((f) => has.has(f)) ? "yes" : "no";
}

/** Listed allergens that a group of foods takes in: whoever cannot eat legumes cannot eat peanuts. Only ever adds. */
const ALLERGEN_FOODS: Record<string, "peanut" | "soy"> = { peanut: "peanut", "soy sauce": "soy" };
export const allergensWithin = (food: string): ("peanut" | "soy")[] =>
  [...new Set((foodsNamed(food) ?? []).flatMap((f) => (Object.hasOwn(ALLERGEN_FOODS, f) ? [ALLERGEN_FOODS[f]] : [])))];

/** The food is one the table can check, for every dish. */
export const isKnownFood = (food: string) => foodsNamed(food) !== null;

/** Words that mean something else as often as a food ("date", "till"), or that stand for a whole group. */
const NOT_ALONE = new Set(["aam", "date", "til", "rai", "gur", "patta", "gram", "spice", "vegetable", "fruit", "pulse", "legume", "nightshade", "allium", "alu", "meen", "sev",
  "semolina", "rava", "sooji", "suji", "paneer", "yogurt", "yoghurt", "curd", "dahi", "butter", "ghee", "cream", "malai", "bean", "pea", "olive"]);
/** Single words that name a food of the table, for spotting a food that a reading left out. */
export const FOOD_WORDS: readonly string[] = [...Object.keys(ALIASES), ...Object.keys(GROUPS)].filter((w) => !w.includes(" ") && !NOT_ALONE.has(w));
/** Words of the dish names themselves ("rice", "dal", "chole"). A reader of sentences treats them as part of a name. */
export const DISH_NAME_WORDS: ReadonlySet<string> = new Set(Object.keys(INGREDIENTS).flatMap((n) => norm(n).split(" ")));

/** The usual ingredients of a dish in words, without the seven allergens (the dish row has those), or null if unknown. */
export function usualIngredients(dishName: string): string[] | null {
  const list = INGREDIENTS[Object.keys(INGREDIENTS).find((k) => k.toLowerCase() === base(dishName).toLowerCase()) ?? ""];
  if (!list) return null;
  const allergenWords = new Set(["wheat", "milk", "butter", "ghee", "cream", "yogurt", "paneer", "egg", "peanut", "cashew", "almond", "walnut", "pistachio", "soy sauce", "prawn", "crab", "semolina"]);
  return [...new Set(list)].filter((f) => !allergenWords.has(f));
}
