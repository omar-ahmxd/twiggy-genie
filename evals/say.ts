import { newSession } from "./client";

/* Quick look at one conversation: tsx evals/say.ts '{"diet":"veg","city":"Pune"}' "something nice" "yes" */
const [profile, ...lines] = process.argv.slice(2);

async function main() {
  const session = await newSession(process.env.BASE_URL ?? "http://localhost:3000", JSON.parse(profile));
  // Printed turn by turn, so a failure later on does not hide what came before.
  console.log(`=== ${profile}`);
  for (const line of lines) {
    let out = `> ${line}\n`;
    const { reply, ms } = await session.send(line);
    for (const p of reply.parts) {
      if (p.type === "text") out += `  "${p.text}"\n`;
      if (p.type === "data-trace") out += `  [${p.data.tool} ${JSON.stringify(p.data.input).slice(0, 170)} -> ${p.data.summary} ${p.data.ms}ms]\n`;
      if (p.type === "data-question") out += `  ASK ${p.data.text} | ${p.data.chips.join(" / ")}\n`;
      if (p.type === "data-options") out += `  OPTIONS ${p.data.dishes.map((d) => `${d.name} ₹${d.price} ${d.restaurant_name}`).join("; ")}\n`;
      if (p.type === "data-preview") out += `  PREVIEW${p.data.second ? " (second)" : ""} ${p.data.cart.items.map((i) => `${i.quantity}x ${i.name}`).join(", ")} = ₹${p.data.cart.total} limit=${p.data.cart.max_total} ${p.data.warnings.join(" ")}\n`;
      if (p.type === "data-order") out += `  ORDER ${p.data.status} ₹${p.data.total}\n`;
    }
    out += `  (${ms} ms, ${JSON.stringify(reply.metadata)})`;
    console.log(out);
  }
}
main().catch((error) => { console.error(profile, lines, error); process.exitCode = 1; });
