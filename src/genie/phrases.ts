import { RECONFIRM_ABOVE } from "../config";
import type { CartOut, ToolOutput } from "../contracts";
import type { OrderStatus } from "../core/lifecycle";
import type { Fault } from "./gate";
import type { Option } from "./messages";
import type { Language, Request } from "./reading";
import type { Judged, WishChange, Wishes } from "./wishes";
import { foodsNamed, isKnownFood, usualIngredients } from "../core/ingredients";
import { ALLERGENS as ALLERGEN_NAMES } from "../db/schema";

/** Hindi is answered in Hinglish, which every reader of it can follow. */
const pick = (language: Language, english: string, hinglish: string) => (language === "english" ? english : hinglish);

const clock = (iso: string) => new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(new Date(iso));
const STATUS: Record<OrderStatus, [string, string]> = {
  PLACED: ["is placed", "lag gaya hai"], ACCEPTED: ["is accepted by the restaurant", "restaurant ne accept kar liya hai"],
  PREPARING: ["is being prepared", "ban raha hai"], OUT_FOR_DELIVERY: ["is out for delivery", "raste mein hai"],
  DELIVERED: ["is delivered", "deliver ho gaya hai"], CANCELLED: ["is cancelled", "cancel ho gaya hai"],
};

const rs = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;
/** "Rs. 12000" and "₹12000" both become "₹12,000", as on the bill. */
export const withCommas = (text: string) => text.replace(/(?:₹|\bRs\.?)\s?(\d{4,})\b/g, (_, digits: string) => rs(Number(digits)));

type Refusal = { reason?: string; offending?: string[]; message?: string };
type Unavailable = NonNullable<ToolOutput<"search_restaurants">["unavailable"]>[number];

const plain = (food: string) => food.replaceAll("_", " ").replace(/(nut)$/, "$1s");
const listed = (foods: string[], and = "and") => foods.map(plain).join(", ").replace(/, ([^,]*)$/, ` ${and} $1`);
const dishCount = (n: number) => `${n} ${n === 1 ? "dish" : "dishes"}`;
const dietName = (diet: string | null) => (diet === "jain" ? "Jain" : diet === "eggetarian" ? "meat-free" : "vegetarian");

export const phrases = {
  /** Statements only: the idea that follows them is the one question. */
  question: (about: "what_to_eat" | "what_to_change" | "no_past_order", language: Language) => ({
    what_to_eat: pick(language, "Tell me a dish, a cuisine or a price limit.", "Dish, cuisine ya budget bata do, bas."),
    what_to_change: pick(language, "Your cart is empty. Tell me which dish you would like.", "Aapka cart khaali hai. Dish ka naam bata do."),
    no_past_order: pick(language, "You have no past orders yet, so I don't know your usual.", "Abhi tak koi order nahi hai, to usual pata nahi."),
  })[about],

  /* ----- the record of wishes ----- */

  /** What is new on the record. `uncheckable`: said once, the first time that such a food comes up. */
  noted: ({ foods: all, diet, guess, limit, careful }: Judged["added"], w: Wishes, { uncheckable, isFirst }: { uncheckable: string[]; isFirst: boolean }, language: Language) => {
    // A food that the recipe table does not know is never promised as left out: only dishes named after it are.
    const isListed = (f: string) => (ALLERGEN_NAMES as readonly string[]).includes(f);
    const unknown = all.filter((f) => !isListed(f) && !isKnownFood(f)), byRecipe = uncheckable.filter(isKnownFood);
    const foods = all.filter((f) => !unknown.includes(f));
    // "Pulses" or "peppers" stand for several foods: the user hears which, so that nothing is a surprise.
    const PLURAL: Record<string, string> = { lentil: "lentils", chickpea: "chickpeas", peanut: "peanuts", "soy sauce": "soy", "black pepper": "black pepper", capsicum: "capsicum", chilli: "chillies" };
    const covers = (f: string) => (foodsNamed(f) ?? []).filter((m) => m !== "fruit" && m !== f.replace(/s$/, "")).map((m) => PLURAL[m] ?? m);
    const groups = foods.filter((f) => !isListed(f) && covers(f).length > 1);
    return [
    ...(foods.length > 0 ? [pick(language, `I leave out ${listed(foods)}.`, `${listed(foods, "aur")} wali dishes nahi dikhaunga.`)] : []),
    ...groups.map((f) => pick(language, `By ${plain(f)} I mean ${covers(f).join(", ").replace(/, ([^,]*)$/, " and $1")}.`, `${plain(f)} mein ${covers(f).join(", ").replace(/, ([^,]*)$/, " aur $1")} sab aate hain.`)),
    ...(diet ? [pick(language, `I keep the whole order ${dietName(diet)}.`, `Poora order ${dietName(diet)} rahega.`)] : []),
    ...(guess ? [pick(language, `That is in case they eat with you. If not, just say "${foods.length > 0 ? `${listed(foods)} ${foods.length > 1 || /nut$/.test(foods[0]) ? "are" : "is"} okay` : "any food is okay"}".`, `Agar woh aapke saath nahi kha rahe, to "${foods.length > 0 ? listed(foods, "aur") : "sab kuch"} chalega" likhiye.`)] : []),
    ...(careful ? [pick(language, `To be careful, that includes prawns, crab and squid. If those are fine, say "shellfish is okay".`, `Ehtiyaat ke liye prawns, crab aur squid bhi nahi dunga. Woh theek hain to "shellfish chalega" likhiye.`)] : []),
    ...(byRecipe.length > 0 && isFirst ? [pick(language, `The menu does not list ${listed(byRecipe, "or")}, so I go by the usual recipe of each dish. Recipes differ, so please tell the restaurant too.`, `Menu mein ${listed(byRecipe, "ya")} ki jaankari nahi hoti, isliye main har dish ki aam recipe se dekhta hoon. Recipe alag ho sakti hai, restaurant ko bhi bata dijiye.`)] : []),
    ...(unknown.length > 0 ? [pick(language, `I cannot check ${listed(unknown, "or")}: the menu does not list it, and I do not know which dishes use it. I only leave out dishes named after it, so please check with the restaurant before you eat.`, `${listed(unknown, "ya")} main check nahi kar sakta: menu mein yeh nahi likha, aur mujhe nahi pata kaunsi dish mein hai. Main sirf us naam wali dishes hataata hoon, khane se pehle restaurant se pooch lijiye.`)] : []),
    ...(limit && (w.total !== null || w.each !== null) ? [pick(language, `Your limit is ${[w.total !== null ? `${rs(w.total)} for the order` : "", w.each !== null ? `${rs(w.each)} each` : ""].filter(Boolean).join(" and ")}.`, `Aapki limit ${[w.total !== null ? rs(w.total) : "", w.each !== null ? `${rs(w.each)} per plate` : ""].filter(Boolean).join(" aur ")} hai.`)] : []),
    ].join(" ");
  },
  leaveOut: (foods: string[], language: Language) => ({
    text: pick(language, `Should I leave out ${listed(foods)}?`, `Kya main ${listed(foods, "aur")} wali dishes hata doon, matlab bilkul na doon?`), chips: [pick(language, "Yes, leave it out", "Haan"), pick(language, "No", "Nahi")],
  }),
  mayHarm: (dish: string, foods: string[], language: Language) => pick(language, `${dish} contains ${listed(foods)}, and you mentioned that before.`, `${dish} mein ${listed(foods, "aur")} hai, aur aapne uska zikr kiya tha.`),
  notLeftOut: (foods: string[], language: Language) => pick(language, `Okay, dishes with ${listed(foods)} are fine.`, `Theek hai, ${listed(foods, "aur")} chalega.`),
  whichFood: (language: Language) => ({ text: pick(language, "Which food should I leave out?", "Kaunsi cheez nahi honi chahiye?"), chips: pick(language, "No peanuts|No dairy|No egg|No gluten", "Mungfali nahi|Doodh nahi|Anda nahi|Gluten nahi").split("|") }),
  notReadEarlier: (text: string, language: Language) => pick(language, `I still could not read your earlier message "${text}", so I show no bill yet. Please say it again in other words.`, `Aapka pehle ka message "${text}" abhi bhi samajh nahi aaya, isliye bill nahi dikha raha. Ek baar alag tarah se likh dijiye.`),
  notReadAgain: (language: Language) => pick(language, "I still cannot read that, sorry. Nothing has changed. Try only a dish name, or \"show my cart\".", "Yeh bhi samajh nahi aaya, sorry. Kuch badla nahi hai. Sirf dish ka naam likhiye, ya \"cart dikhao\"."),
  notRead: (language: Language) => pick(language, "Sorry, I could not read your last message, so I have changed and ordered nothing. Please say it again in other words.", "Sorry, aapka message samajh nahi aaya, isliye kuch badla ya order nahi kiya. Ek baar alag tarah se likh dijiye."),
  /** One question that names the old and the new value. */
  change: (change: WishChange, now: Wishes, dish: string | null, language: Language) => {
    const step = (from: number | null, to: number | null, each: boolean) => {
      const unit = each ? pick(language, " each", " per plate") : "";
      return to === null ? pick(language, `remove your limit of ${rs(from!)}${unit}`, `aapki ${rs(from!)}${unit} ki limit hata doon`)
        : pick(language, `raise your limit from ${rs(from!)}${unit} to ${rs(to)}${unit}`, `limit ${rs(from!)}${unit} se ${rs(to)}${unit} kar doon`);
    };
    const parts = [
      ...(change.total !== undefined ? [step(now.total, change.total, false)] : []),
      ...(change.each !== undefined ? [step(now.each, change.each, true)] : []),
      ...(change.allow ? [pick(language, `allow dishes with ${listed(change.allow)} again, which I am leaving out now`, `${listed(change.allow, "aur")} wali dishes phir se dikhaoon, jo abhi nahi dikha raha`)] : []),
      ...(change.anyDiet ? [pick(language, `stop keeping to ${dietName(now.diet)} food, as you asked before`, `sirf ${dietName(now.diet)} khane ki shart hata doon`)] : []),
    ];
    const amount = change.total ?? change.each;
    return {
      text: pick(language, `Should I ${parts.join(" and ")}${dish ? ` for ${dish}` : ""}?`, `${dish ? `${dish} ke liye ` : "Kya main "}${parts.join(" aur ")}?`),
      chips: [typeof amount === "number" && parts.length === 1 ? pick(language, `Raise my limit to ${rs(amount)}${change.each ? " each" : ""}`, `Limit ${rs(amount)} kar do`) : pick(language, "Yes", "Haan"), pick(language, "No", "Nahi")],
    };
  },
  changedWish: (change: WishChange, before: Wishes, language: Language) => {
    const limit = change.total !== undefined ? change.total : change.each;
    if (limit !== undefined) return limit === null ? pick(language, `Okay, no limit ${change.total === null ? "for the whole order" : "per item"} any more.`, `Theek hai, ab ${change.total === null ? "poore order" : "ek item"} ki koi limit nahi.`) : pick(language, `Okay, your limit is ${rs(limit)}${change.each ? " each" : ""} now.`, `Theek hai, ab limit ${rs(limit)} hai.`);
    return change.allow ? pick(language, `Okay, dishes with ${listed(change.allow)} are allowed again.`, `Theek hai, ab ${listed(change.allow, "aur")} chalega.`) : pick(language, `Okay, I no longer keep to ${dietName(before.diet)} food. Your profile still counts.`, `Theek hai, ab sirf ${dietName(before.diet)} khane ki shart nahi hai. Aapki profile phir bhi lagti hai.`);
  },
  sameQuestion: (question: string, language: Language) => `${question} ${pick(language, 'Tap the button or type "yes".', 'Button dabaiye, ya "haan" likhiye.')}`,
  /** Instead of the same question again. */
  otherWays: (amount: number, each: boolean, inCart: boolean, language: Language) => inCart
    ? pick(language, `I keep to your limit. You can ask for something cheaper, remove a dish, or type "raise my limit to ${rs(amount)}${each ? " each" : ""}".`, `Aapki limit wahi rahegi. Kuch sasta maangiye, koi dish hata dijiye, ya likhiye "limit ${rs(amount)}${each ? " per plate" : ""} kar do".`)
    : pick(language, `I keep to your limit. You can name another dish, cuisine or restaurant, or type "raise my limit to ${rs(amount)}${each ? " each" : ""}".`, `Aapki limit wahi rahegi. Koi aur dish, cuisine ya restaurant bataiye, ya likhiye "limit ${rs(amount)}${each ? " per plate" : ""} kar do".`),

  /* ----- the search ----- */

  tooDear: (dish: string, price: number, quantity: number, total: number, limit: number, language: Language) => {
    const sum = quantity > 1 || total > price * quantity ? pick(language, `, which makes ${rs(total)} in all`, `, yaani kul ${rs(total)}`) : "";
    return pick(language,
      `Nothing fits your limit of ${rs(limit)}. The cheapest I found is ${quantity > 1 ? `${quantity} x ` : ""}${dish} at ${rs(price)}${quantity > 1 ? " each" : ""}${sum}.`,
      `${rs(limit)} ki limit mein kuch nahi mila. Sabse sasta ${quantity > 1 ? `${quantity} x ` : ""}${dish} hai, ${rs(price)}${quantity > 1 ? " ka ek" : ""}${sum}.`);
  },
  tooSlow: (minutes: number, language: Language) => pick(language, `Nothing like that arrives within ${minutes} minutes. These are the fastest.`, `${minutes} minute mein aisa kuch nahi aa sakta. Yeh sabse jaldi aayenge.`),
  none: (wanted: string, city: string, language: Language) => pick(language, `I found no ${wanted} in ${city}.`, `${city} mein ${wanted} nahi mila.`),
  /** It exists, but not for this user. The server says why. */
  unavailable: ({ dish, reason, because, lowest_price, earliest_minutes }: Unavailable, language: Language) => ({
    allergen: () => pick(language, `I cannot offer you ${dish}, because it contains ${listed(because.split(", "))}.`, `${dish} aapke liye nahi: usmein ${listed(because.split(", "), "aur")} hai.`),
    diet: () => pick(language, `I cannot offer you ${dish}, because it does not fit your ${because} diet.`, `${dish} aapki ${because} diet ke hisaab se nahi hai.`),
    restaurant_closed: () => pick(language, `${because} has ${dish}, but it is closed right now.`, `${dish} ${because} mein hai, par woh abhi band hai.`),
    too_dear: () => pick(language, `${dish} costs at least ${rs(lowest_price ?? 0)}.`, `${dish} kam se kam ${rs(lowest_price ?? 0)} ki hai.`),
    too_slow: () => pick(language, `${dish} takes at least ${earliest_minutes} minutes.`, `${dish} aane mein kam se kam ${earliest_minutes} minute lagenge.`),
  })[reason](),
  /** The dish and food of askedToLeaveOut in a reply, in either language, or null. */
  refusedIn: (reply: string): { dish: string; food: string } | null => {
    const m = reply.match(/so I did not add (.+?)\. Say "(.+?) is okay"/) ?? reply.match(/isliye (.+?) add nahi kiya\. Chahiye to "(.+?) chalega"/);
    return m ? { dish: m[1], food: m[2] } : null;
  },
  /** A bare yes to askedToLeaveOut: it allows nothing and picks nothing. */
  yesToRefusal: (dish: string, food: string, language: Language) => pick(language,
    `${food[0].toUpperCase()}${food.slice(1)} is still left out, so ${dish} is not in your cart. If ${food} is fine for you, say "${food} is okay". Or tell me another dish.`,
    `${food[0].toUpperCase()}${food.slice(1)} abhi bhi mana hai, isliye ${dish} cart mein nahi hai. ${food} chalta hai to "${food} chalega" likhiye. Ya koi aur dish bataiye.`),
  askedToLeaveOut: (dish: string, food: string, language: Language) => pick(language, `You asked me to leave out ${plain(food)}, so I did not add ${dish}. Say "${plain(food)} is okay" if you want it.`, `Aapne ${plain(food)} mana kiya tha, isliye ${dish} add nahi kiya. Chahiye to "${plain(food)} chalega" likhiye.`),
  couldNotMatch: (missing: string, language: Language) => pick(language, `Nothing matches ${missing}, so this is the closest.`, `${missing} se kuch match nahi hua, yeh sabse kareeb hai.`),
  hereAreOptions: (exact: boolean, language: Language) => exact ? pick(language, "Here is what fits. Which one would you like?", "Yeh options hain. Kaunsa chahiye?") : pick(language, "These would suit you instead. Would you like one of them?", "Iski jagah yeh mil sakta hai. Inmein se kuch chahiye?"),
  nothingFits: (language: Language) => pick(language, "I found nothing that fits all your wishes. Try another dish or cuisine.", "Aapki saari shartein ek saath kisi dish mein nahi mili. Koi aur dish ya cuisine bataiye."),
  nothingMore: (compared: "cheaper" | "dearer" | "less_spicy" | "more_spicy", language: Language) => pick(language, `I found nothing ${compared === "dearer" ? "more expensive" : compared.replace("_", " ")} that suits you.`, `Isse ${{ cheaper: "sasta", dearer: "mehenga", less_spicy: "kam teekha", more_spicy: "zyada teekha" }[compared]} kuch nahi mila.`),
  pickedRestaurant: (asked: string, picked: string | null, closed: boolean, language: Language) => picked === null ? pick(language, `${asked} is closed right now.`, `${asked} abhi band hai.`) : pick(language,
    `${asked} ${closed ? "is closed" : "is not in your city"}, so I picked the nearest name, ${picked}.`,
    `${asked} ${closed ? "band hai" : "aapke sheher mein nahi hai"}, isliye sabse milta-julta naam ${picked} chuna.`),
  notUnder: (dish: string, limit: number, d: Option, language: Language) => pick(language, `There is no ${dish} within ${rs(limit)}. It starts at ${rs(d.price)}, at ${d.restaurant_name}.`, `${rs(limit)} mein ${dish} nahi hai. ${rs(d.price)} se shuru hai, ${d.restaurant_name} mein.`),
  notThere: (restaurant: string, language: Language) => pick(language, `${restaurant} has nothing that fits.`, `${restaurant} mein aisa kuch nahi hai.`),
  noSuchRestaurant: (asked: string, language: Language) => pick(language, `I found no restaurant called ${asked} in your city.`, `${asked} naam ka restaurant aapke sheher mein nahi mila.`),
  /** What choosing a card will do, said before the choice. */
  willReplace: (old: string, restaurant: string, language: Language) => pick(language,
    `An order holds one restaurant. If you choose a dish from another one, it replaces ${old} from ${restaurant}.`, `Ek order mein ek hi restaurant hota hai. Doosre restaurant ki dish chunoge to ${restaurant} ka ${old} hat jayega.`),
  oneRestaurant: (restaurant: string, language: Language) => pick(language,
    `That is only at other restaurants, and one order holds dishes from one restaurant. Your cart has several dishes from ${restaurant}. Order those, or say "empty my cart" to start again.`,
    `Yeh sirf doosre restaurant mein hai, aur ek order mein ek hi restaurant hota hai. Cart mein ${restaurant} ki kai dishes hain. Unhe order kar lo, ya "cart khaali karo" bolo.`),
  notHere: (dish: string, restaurant: string, language: Language) => pick(language, `${restaurant} has no ${dish}, and one order holds one restaurant, so ${dish} is not in the cart.`, `${restaurant} mein ${dish} nahi hai, aur ek order mein ek hi restaurant hota hai, isliye ${dish} cart mein nahi hai.`),

  /* ----- facts ----- */

  /** `d` is the first of a search that was sorted this way. */
  best: (by: NonNullable<Request["best"]>, d: Option, language: Language) => {
    const at = `${d.name}, ${rs(d.price)}, ${d.restaurant_name}`;
    return {
      cheapest: () => pick(language, `The cheapest is ${at}.`, `Sabse sasta: ${at}.`), dearest: () => pick(language, `The most expensive is ${at}.`, `Sabse mehenga: ${at}.`),
      top_rated: () => pick(language, `The best rated is ${at}, with ${d.rating} of 5.`, `Sabse achhi rating: ${at}, 5 mein se ${d.rating}.`),
      fastest: () => pick(language, `The fastest is ${at}, in about ${d.eta_minutes} minutes.`, `Sabse jaldi: ${at}, lagbhag ${d.eta_minutes} minute.`),
    }[by]();
  },
  startsAt: (what: string, d: Option, language: Language) => pick(language, `${what} starts at ${rs(d.price)}, at ${d.restaurant_name}.`, `${what} ${rs(d.price)} se shuru hai, ${d.restaurant_name} mein.`),
  priceInCart: (name: string, price: number, language: Language) => pick(language, `${name} in your cart costs ${rs(price)} each.`, `Cart wali ${name} ${rs(price)} ki ek hai.`),
  comparison: (found: { what: string; price: number }[], language: Language) => {
    const [a, b] = found;
    const each = found.map((f) => pick(language, `${f.what} starts at ${rs(f.price)}`, `${f.what} ${rs(f.price)} se shuru hai`)).join(pick(language, " and ", " aur "));
    return `${each}. ${a.price === b.price ? pick(language, "Both start at the same price.", "Dono ka daam ek jaisa shuru hota hai.") : pick(language, `So ${a.what} is cheaper.`, `Yaani ${a.what} sasta hai.`)}`;
  },
  available: (what: string, language: Language) => pick(language, `Yes, there is ${what}.`, `Haan, ${what} hai.`),
  spiceOf: (d: Pick<Option, "name" | "spice_level">, language: Language) => pick(language, `${d.name} has spice level ${d.spice_level} of 5${d.spice_level < 2 ? ", so it is mild" : d.spice_level > 2 ? ", so it is spicy" : ""}.`, `${d.name} ka spice level 5 mein se ${d.spice_level} hai${d.spice_level < 2 ? ", yaani kam teekha" : d.spice_level > 2 ? ", yaani teekha" : ""}.`),
  /** `leftOut`: a food of the record that this dish usually has. */
  contentsOf: (d: Pick<Option, "name" | "allergens">, language: Language, leftOut?: string) => {
    const usual = usualIngredients(d.name)?.slice(0, 8);
    return [
      d.allergens.length > 0 ? pick(language, `${d.name} contains ${listed(d.allergens)}.`, `${d.name} mein ${listed(d.allergens, "aur")} hai.`) : pick(language, `The menu lists none of the common allergens for ${d.name}.`, `${d.name} mein menu ke hisaab se koi aam allergen nahi hai.`),
      usual ? pick(language, `The menu lists no other ingredients. By the usual recipe it has ${listed(usual)}${(usualIngredients(d.name)?.length ?? 0) > usual.length ? " among others" : ""}, but recipes differ.`, `Baaki ingredients menu mein nahi hote. Aam recipe mein ${listed(usual, "aur")} hota hai, par recipe alag ho sakti hai.`)
        : pick(language, "The menu does not list other ingredients.", "Baaki ingredients menu mein nahi likhe hote."),
      ...(leftOut ? [pick(language, `It usually has ${plain(leftOut)}, which you asked me to leave out, so I will not add it.`, `Ismein aam taur par ${plain(leftOut)} hota hai, jo aapne mana kiya hai, isliye main ise add nahi karunga.`)] : []),
    ].join(" ");
  },
  /** The answer to "does it contain X?", for every kind of the dish that is on offer. */
  whetherIn: (dish: string, allergen: string, holding: string[], lacking: string[], language: Language) => holding.length === 0
    ? pick(language, `For ${dish} the menu does not list ${plain(allergen)}.`, `${dish} ke liye menu mein ${plain(allergen)} nahi likha hai.`)
    : lacking.length === 0 ? pick(language, `${dish} contains ${plain(allergen)}.`, `${dish} mein ${plain(allergen)} hai.`)
    : pick(language, `${dish} from ${holding[0]} contains ${plain(allergen)}. For the one from ${lacking[0]} the menu does not list it.`, `${holding[0]} ke ${dish} mein ${plain(allergen)} hai. ${lacking[0]} wale ke liye menu mein nahi likha hai.`),
  containing: (allergen: string, count: number | null, dishes: string[], language: Language) => pick(language,
    `${count ? `${dishCount(count)} near you ${count === 1 ? "contains" : "contain"}` : "These contain"} ${plain(allergen)}, for example: ${listed(dishes)}.`,
    `${plain(allergen)} ${count ? `aapke paas ki ${count} dishes` : "in"} mein hai, jaise: ${listed(dishes, "aur")}.`),
  noneFits: (allergen: string, count: number, language: Language) => pick(language, `${dishCount(count)} near you ${count === 1 ? "contains" : "contain"} ${plain(allergen)}, but none fits everything else you told me.`, `${plain(allergen)} aapke paas ki ${count} dishes mein hai, par aapki baaki pasand se koi match nahi karti.`),
  noneLists: (allergen: string, language: Language) => pick(language, `At the restaurants that are open near you, no menu lists ${plain(allergen)}.`, `Aapke paas khule restaurants ke menu mein kisi dish ke saath ${plain(allergen)} nahi likha hai.`),
  leavingOut: (allergen: string, count: number | null, language: Language) => pick(language,
    `${count ? `${dishCount(count)} near you ${count === 1 ? "contains" : "contain"} ${plain(allergen)}. ` : ""}I leave out ${plain(allergen)} for you, so I show none of them.`,
    `${count ? `${plain(allergen)} aapke paas ki ${count} dishes mein hai. ` : ""}Aapke liye ${plain(allergen)} wali dishes nahi dikhata.`),
  cannotList: (allergen: string, language: Language) => pick(language, `I could not look up which dishes contain ${plain(allergen)}. Ask me about one dish, and I tell you what the menu lists.`, `Yeh nahi dekh paya ki kin dishes mein ${plain(allergen)} hai. Kisi ek dish ka naam bataiye, to menu mein jo likha hai woh bata dunga.`),
  minutesOf: (name: string, minutes: number, language: Language) => pick(language, `${name} takes about ${minutes} minutes to reach you.`, `${name} aane mein lagbhag ${minutes} minute lagenge.`),
  address: (address: string, language: Language) => pick(language, `I deliver to the address in your profile: ${address}. I cannot change it in the chat, but you can at /profile.`, `Delivery aapki profile ke address par hogi: ${address}. Chat mein nahi badal sakta, par aap /profile par badal sakte hain.`),
  aboutGenie: (language: Language) => pick(language, "I am Genie, Twiggy's AI assistant. I find dishes, fill your cart, and place an order after you say yes to the bill.", "Main Genie hoon, Twiggy ka AI assistant. Dishes dhoondhta hoon, cart bharta hoon, aur bill par aapke haan ke baad order karta hoon."),
  cannotTell: (language: Language) => pick(language, "I can't tell you that. I can find dishes, show prices, fill your cart and track your order.", "Yeh main nahi bata sakta. Main dishes dhoondh sakta hoon, daam bata sakta hoon, cart bhar sakta hoon aur order track kar sakta hoon."),

  /* ----- the cart ----- */

  added: (quantity: number, dish: string, restaurant: string, language: Language) => pick(language,
    `I added ${quantity} x ${dish} from ${restaurant}.`, `${restaurant} se ${quantity} x ${dish} cart mein add kar diya.`),
  whichOne: (count: number, language: Language) => pick(language, `${count} portions, gladly. Which one would you like?`, `${count} plate, zaroor. Kaunsi dish chahiye?`),
  nothingElse: (language: Language) => pick(language, "I found nothing else that fits.", "Isse alag kuch nahi mila."),
  yourPick: (language: Language) => pick(language, "That is my pick. For others, say \"something else\".", "Yeh meri pasand hai. Doosri dish ke liye \"kuch aur\" boliye."),
  isSpicy: (d: Pick<Option, "name" | "spice_level">, language: Language) => pick(language, `Careful, ${d.name} is spicy: ${d.spice_level} of 5.`, `Dhyan rahe, ${d.name} teekhi hai: 5 mein se ${d.spice_level}.`),
  changed: (quantity: number, dish: string, language: Language) => pick(language, `Done, that is now ${quantity} x ${dish}.`, `Ho gaya, ab ${quantity} x ${dish} hai.`),
  removed: (dish: string, empty: boolean, language: Language) => empty
    ? pick(language, `I removed ${dish}. Your cart is empty now.`, `${dish} hata diya. Ab cart khaali hai.`)
    : pick(language, `I removed ${dish}.`, `${dish} hata diya.`),
  atMost: (language: Language) => pick(language, "I can add at most 20 of one dish.", "Ek dish zyada se zyada 20 ho sakti hai."),
  whichLine: (names: string[], quantity: number, language: Language) => ({
    text: pick(language, `Which dish should be ${quantity}?`, `Kaunsi dish ${quantity} karni hai?`), chips: names.map((n) => pick(language, `Make the ${n} ${quantity}`, `${n} ${quantity} kar do`)),
  }),
  noNotes: (language: Language) => pick(language, "I can only order dishes as the menu has them. There are no notes to the restaurant, so nothing has changed.", "Dish jaisi menu mein hai, waisi hi aati hai. Restaurant ko note nahi bhej sakta, isliye kuch badla nahi."),
  notInCart: (dish: string, language: Language) => pick(language, `${dish} is not in your cart.`, `${dish} aapke cart mein nahi hai.`),
  gaveWay: (old: string, restaurant: string, language: Language) => pick(language,
    `It replaces ${old} from ${restaurant}, because one order holds one restaurant.`, `Yeh ${restaurant} ke ${old} ki jagah aaya, kyunki ek order mein ek hi restaurant hota hai.`),
  costsMore: (difference: number, language: Language) => pick(language, `That is ${rs(difference)} more than before.`, `Yeh pehle se ${rs(difference)} zyada hai.`),
  lost: (names: string[], language: Language) => pick(language, `I removed ${names.join(" and ")}, because the restaurant cannot serve it to you any more.`, `${names.join(" aur ")} hata diya, kyunki ab yeh aapko nahi mil sakta.`),
  onlyOne: (asked: number, limit: number, language: Language) => pick(language,
    `${asked} portions do not fit your limit of ${rs(limit)}, so this is for one portion.`, `${rs(limit)} mein ${asked} nahi aate, isliye yeh ek ke liye hai.`),
  overLimit: (total: number, limit: number, language: Language) => pick(language,
    `That would cost ${rs(total)}, which is over your limit of ${rs(limit)}, so I did not change the cart.`, `Yeh ${rs(total)} ka hoga, jo aapki ${rs(limit)} ki limit se upar hai, isliye cart nahi badla.`),
  emptied: (language: Language) => pick(language, "I removed everything. Your cart is empty now.", "Sab hata diya. Ab cart khaali hai."),
  alreadyEmpty: (language: Language) => pick(language, "Your cart is already empty.", "Aapka cart pehle se khaali hai."),
  askToEmpty: (language: Language) => ({ text: pick(language, "Should I empty your cart?", "Kya cart khaali kar doon?"), chips: [pick(language, "Yes", "Haan"), pick(language, "No", "Nahi")] }),
  usual: (restaurant: string, language: Language) => pick(language, `Your usual from ${restaurant} is in the cart.`, `${restaurant} se aapka usual cart mein hai.`),
  usualPart: (restaurant: string, language: Language) => pick(language, `Only part of your usual from ${restaurant} is in the cart.`, `${restaurant} se aapke usual ka ek hissa cart mein hai.`),
  noRoom: (dish: string, limit: number, language: Language) => pick(language, `${dish} is missing, because it would go over your limit of ${rs(limit)}.`, `${dish} nahi hai, kyunki woh aapki ${rs(limit)} ki limit se upar jata.`),
  notUsual: (dish: string, language: Language) => pick(language, `${dish} has something you asked to avoid, so I did not add it.`, `${dish} mein kuch hai jo aapne mana kiya tha, isliye add nahi kiya.`),

  /* ----- the bill ----- */

  /** For dishes that are in the cart but cannot be ordered. */
  faults: (faults: Fault[], language: Language) => faults.map((f) => {
    const [english, hinglish] = {
      allergen: () => [`contains ${listed(f.why === "allergen" ? f.allergens : [])}, which you avoid`, `mein ${listed(f.why === "allergen" ? f.allergens : [], "aur")} hai, jo aapko nahi chahiye`],
      food: () => [`has ${f.why === "food" ? plain(f.food) : ""} in its name, which you asked me to leave out`, `mein ${f.why === "food" ? plain(f.food) : ""} hai, jo aapne mana kiya tha`],
      diet: () => [`does not fit your ${f.why === "diet" ? f.diet : ""} diet`, `aapki ${f.why === "diet" ? f.diet : ""} diet ke hisaab se nahi hai`],
      closed: () => ["cannot be ordered, because the restaurant is closed right now", "abhi order nahi ho sakti, restaurant band hai"],
      gone: () => ["is no longer on the menu", "ab menu mein nahi hai"],
      each: () => [`costs ${f.why === "each" ? rs(f.price) : ""}, above your limit of ${f.why === "each" ? rs(f.limit) : ""} each`, `${f.why === "each" ? rs(f.price) : ""} ki hai, aapki limit ${f.why === "each" ? rs(f.limit) : ""} hai`],
    }[f.why]();
    return pick(language, `${f.name} is in your cart, but it ${english}.`, `${f.name} aapke cart mein hai, par ${hinglish}.`);
  }).join(" "),
  notOrderable: (language: Language) => pick(language, "So I have not ordered anything.", "Isliye kuch order nahi kiya."),
  removeFaults: (names: string[], language: Language) => ({
    text: pick(language, `Should I remove ${names.length === 1 ? names[0] : "them"}? You can also tell me what you would like instead.`, `${names.length === 1 ? names[0] : "Inhe"} hata doon? Ya bataiye iski jagah kya chahiye.`),
    chips: [pick(language, names.length === 1 ? "Remove it" : "Remove them", "Hata do"), pick(language, "No, keep it", "Nahi")],
  }),
  cartOverLimit: (total: number, limit: number, language: Language) => pick(language,
    `Your cart costs ${rs(total)}, which is above your limit of ${rs(limit)}, so I cannot order it like this.`, `Aapka cart ${rs(total)} ka hai, jo aapki ${rs(limit)} ki limit se upar hai, isliye order nahi kar sakta.`),
  cheaperChip: (language: Language) => pick(language, "Something cheaper", "Kuch sasta"),
  waiting: (language: Language) => pick(language, "Shall I place this order? Say yes to confirm.", "Order kar doon? Confirm karne ke liye haan boliye."),
  billWaits: (language: Language) => pick(language, "Your cart stays as it is. For the bill, say \"show my cart\".", "Aapka cart waisa hi hai. Bill ke liye \"cart dikhao\" likhiye."),
  sayExactly: (language: Language) => pick(language, `I was not sure that was a yes, so nothing is ordered yet. To order, tap "Confirm order" or type "yes".`, `Mujhe pakka nahi laga ki yeh haan tha, isliye abhi order nahi hua. Order ke liye "Confirm order" dabaiye, ya sirf "haan" likhiye.`),
  sayExactlyAgain: (language: Language) => pick(language, `Nothing is ordered yet. I only order on a clear "yes" or a tap on "Confirm order". Or tell me what to change.`, `Abhi kuch order nahi hua. Main sirf saaf "haan" ("yes") ya "Confirm order" par order karta hoon. Ya bataiye kya badalna hai.`),
  waitingAgain: ({ total, budget }: Pick<CartOut, "total" | "budget">, language: Language) => {
    const limits = [budget !== null && total > budget ? pick(language, `your budget of ${rs(budget)}`, `aapke ${rs(budget)} ke budget`) : "", total > RECONFIRM_ABOVE ? `${rs(RECONFIRM_ABOVE)}` : ""].filter(Boolean);
    return pick(language,
      `The total of ${rs(total)} is above ${limits.join(" and ")}. Nothing has been ordered yet. Are you sure? Say yes once more to place it.`,
      `Total ${rs(total)} hai, jo ${limits.join(" aur ")} se zyada hai. Abhi order nahi hua hai. Pakka? Ek baar aur haan boliye.`);
  },
  /** Server warnings are written for an agent. Cards show them to the user. */
  warning: (text: string) => withCommas(text).replace(/\bthe user's\b/g, "your").replace(/ Tell the user\.$/, ""),
  alreadyPlaced: (restaurant: string, language: Language) => pick(language,
    `That order from ${restaurant} is already placed, so I did not order it again.`, `${restaurant} ka yeh order pehle hi lag chuka hai, isliye dobara nahi kiya.`),
  placed: (total: number, language: Language) => pick(language, `Done! Your order for ${rs(total)} is placed.`, `Ho gaya! ${rs(total)} ka order lag gaya.`),
  notPlaced: (language: Language) => pick(language, "Your cart or that preview is out of date, so nothing was ordered.", "Cart ya preview purana ho gaya tha, isliye order nahi hua."),
  keptAsIs: (language: Language) => pick(language, "Okay, I leave it as it is.", "Theek hai, waise hi rehne deta hoon."),
  kept: (language: Language) => pick(language, "Okay, I leave it as it is. What would you like to do next?", "Theek hai, waise hi rehne deta hoon. Ab kya karna hai?"),
  declined: (cartEmpty: boolean, placed: string | null, language: Language) => [
    cartEmpty ? pick(language, "No problem. Tell me if you want something else.", "Koi baat nahi. Kuch aur chahiye to bataiye.")
      : pick(language, "Okay, I won't order it. Your cart is saved. Want to change something?", "Theek hai, order nahi kar raha. Cart saved hai. Kuch badalna hai?"),
    ...(placed ? [pick(language, `Your earlier order of ${placed} stays. To cancel that one, type "cancel my order".`, `Aapka pehle ka order ${placed} waise hi hai. Use cancel karna ho to "mera order cancel karo" likhiye.`)] : []),
  ].join(" "),

  /* ----- orders ----- */

  arrives: (at: string, language: Language) => pick(language, `It should reach you at about ${clock(at)}.`, `Lagbhag ${clock(at)} baje tak aa jana chahiye.`),
  tracked: (status: OrderStatus, restaurant: string | undefined, next: { status: OrderStatus; at: string } | null | undefined, language: Language) => {
    const from = restaurant ? pick(language, ` from ${restaurant}`, `${restaurant} ka `) : "";
    const upcoming = next && next.status.toLowerCase().replaceAll("_", " ");
    return pick(language,
      `Your order${from} ${STATUS[status][0]}.${next ? ` Next: ${upcoming}, at about ${clock(next.at)}.` : ""}`,
      `${from}order ${STATUS[status][1]}.${next ? ` Iske baad: ${upcoming}, lagbhag ${clock(next.at)} baje.` : ""}`);
  },
  noOrder: (language: Language) => pick(language, "You have no orders yet.", "Abhi tak aapka koi order nahi hai."),
  noLiveOrder: (language: Language) => pick(language, "You have no order that can still be cancelled.", "Aisa koi order nahi hai jo cancel ho sake."),
  orderLabel: (items: { quantity: number; name: string }[], restaurant: string) => `${items.map((i) => `${i.quantity} x ${i.name}`).join(", ")} from ${restaurant}`,
  noSuchOrder: (labels: string[], language: Language) => pick(language, `No live order matches that. You have: ${labels.join("; ")}.`, `Aisa koi order nahi mila. Aapke order: ${labels.join("; ")}.`),
  canCancel: (label: string, language: Language) => pick(language, `Your order of ${label} can still be cancelled.`, `Aapka order ${label} abhi cancel ho sakta hai.`),
  askToCancel: (language: Language) => ({ text: pick(language, "Should I cancel it?", "Cancel kar doon?"), chips: [pick(language, "Yes, cancel it", "Haan, cancel kar do"), pick(language, "No, keep it", "Nahi")] }),
  askWhichToCancel: (labels: string[], language: Language) => ({ text: pick(language, "Which order should I cancel?", "Kaunsa order cancel karoon?"), chips: labels }),
  cancelled: (label: string, language: Language) => pick(language, `Your order of ${label} is cancelled.`, `${label} ka order cancel ho gaya.`),
  tooLate: (label: string, language: Language) => pick(language, `It is too late to cancel your order of ${label}: it is out for delivery or delivered.`, `${label} ka order ab cancel nahi ho sakta, nikal chuka hai.`),

  /** The server explains refusals to an agent. This is the same for a person. */
  refused: ({ reason, offending = [], message }: Refusal, dish: string, limit: number | null, language: Language) => {
    switch (reason) {
      case "allergen": return pick(language, `${dish} contains ${listed(offending)}, which you are allergic to, so I did not add it.`, `${dish} mein ${listed(offending, "aur")} hai, jisse aapko allergy hai, isliye add nahi kiya.`);
      case "diet": return pick(language, `${dish} does not fit your diet, so I did not add it.`, `${dish} aapki diet ke hisaab se nahi hai, isliye add nahi kiya.`);
      case "restaurant_closed": return pick(language, "That restaurant is closed right now.", "Woh restaurant abhi band hai.");
      case "over_max_total": return pick(language, `That would go over your limit of ${rs(limit!)}, so I did not change the cart. Tell me a higher limit if you still want it.`, `Yeh aapki ${rs(limit!)} ki limit se upar ho jayega, isliye cart nahi badla. Phir bhi chahiye to nayi limit bataiye.`);
      case "not_in_cart": return phrases.notInCart(dish, language);
      case "quantity_limit": return phrases.atMost(language);
      default: return message ? withCommas(message) : pick(language, "That did not work.", "Yeh nahi ho paya.");
    }
  },
};

/** The words that stand above a bill. Any other question beside a bill makes a yes unclear. */
export const isBillQuestion = (text: string) => (["english", "hinglish"] as const).some((l) => phrases.waiting(l) === text.trim()) || /^(The total of ₹|Total ₹)/.test(text.trim());
