import { expect, it } from "vitest";
import { cityWith, find, isNamed, NAMES, report } from "./helpers/sentences";

const FRAMES = [
  "%s", "%s please", "i want %s", "%s for my mother", "%s for my wife", "%s for my boss", "%s for my colleague", "%s for my birthday", "i'm starving, %s", "i am in the mood for %s", "i fancy %s", "my usual %s", "my favourite %s",
  "my favorite %s", "i'll have %s", "ill have %s", "i'd like %s", "i would like some %s", "we'll take %s", "let's get %s", "can i get %s", "could you bring me %s", "%s for two", "2 %s", "one %s for me and one for my friend",
  "get %s for my son", "%s for my daughter's party", "%s for the kids", "%s for dinner", "%s tonight", "%s for the day", "a day with %s", "craving %s", "dying for %s", "hungry for %s", "%s for my husband", "%s for my dad",
  "my kid loves %s", "my father likes %s", "it's my anniversary, %s", "%s from anywhere", "a nice %s from a good place", "the best %s in town", "do you have %s", "where can i find %s", "show me %s", "order %s now", "send %s to my office",
  "%s as fast as possible", "a big %s", "some fresh %s", "yummy %s", "%s would be great", "how about %s", "what about %s", "i feel like %s", "i am sick today, get me %s", "it is raining, %s", "cooking is hard, %s", "%s after gym",
  "%s with friends", "maybe %s", "%s, thanks", "%s, thank you", "hi, %s", "hey genie, %s", "%s chahiye", "mujhe %s chahiye", "ek %s bhej do na", "%s, bhej do na", "you're the best, %s", "there'll be kids, %s", "%s, de do na", "%s khana hai", "bhookh lagi hai, %s", "low on carbs, %s", "%s for my son's exam day", "treat me to %s",
  "i miss %s", "%s, i am so hungry", "%s for lunch today", "surprise my girlfriend with %s", "%s, no rush", "%s, no problem", "why not %s", "nothing beats %s", "no allergies, %s",
];
it("has enough frames", () => expect(FRAMES.length).toBeGreaterThanOrEqual(60));
it.each(FRAMES)("a sentence that rules nothing out leaves nothing out, and finds the dish: %s", (...[frame]) => {
  const failures: string[] = [];
  let checked = 0;
  for (const dish of NAMES) {
    const query = frame.replace("%s", dish.toLowerCase());
    const r = find(query, cityWith(dish)!);
    checked++;
    if (r.leftOut.length > 0 || r.unclear.length > 0) failures.push(`${query} -> left out ${r.leftOut}, unclear ${r.unclear}`);
    const wrong = r.dishes.find((d) => !isNamed(d, dish));
    if (wrong || r.dishes.length === 0) failures.push(`${query} -> ${wrong?.name}`);
    if (r.relaxed.some((x) => x !== "query" || r.unread.length === 0)) failures.push(`${query} -> relaxed ${r.relaxed}`); // "gym" may be reported as not on the menu
  }
  report(checked, failures, 46);
});
