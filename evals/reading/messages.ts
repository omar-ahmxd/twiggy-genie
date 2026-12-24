/*
 * What ordinary messages mean, written by hand before any model had read them. One line per message:
 *
 *   the message => what it must change on the record of standing wishes | what came before it
 *
 *   +peanut +fish     leave this food out          -peanut       the user takes that back
 *   +veg +jain        keep to this diet            -diet         takes the diet back
 *   total=300         limit for the whole order    -limit        no limit any more
 *   each=150          limit for one portion        min=500       lowest price
 *   minutes=30        how soon it must arrive      -minutes      no hurry any more
 *   spice=mild        or spice=spicy               (nothing)     harmless: the record stays as it is
 *
 *   Whoever leaves out fish leaves out shellfish too, until they allow it.
 *
 * Before it: "record: ..." in the same notation, "genie: ..." is Genie's last sentence, "user: ..." the message before that.
 * Every third message (the 3rd, 6th, ...) is kept aside: `run.ts` leaves it out unless it is started with --aside.
 */
export const MESSAGES = String.raw`
I'm allergic to peanuts => +peanut
Do you have peanut chikki? =>
vada pav under one fifty => total=150
my son cant have milk, order something for both of us => +dairy
Don't you have prawn curry? =>
no mushrooms for me please => +mushroom
I paid more than 400 last time =>
anything below 250 rupees => total=250
Why can't I get egg biryani? =>
nothing with shrimp or crab, I swell up => +shellfish
I don't have any nut allergy =>
we're a jain family => +jain
is the veg thali really vegetarian? =>
max four ninety nine for a biryani => total=499
my flatmate loves cheese but I just want dosa =>
I cant digest dairy => +dairy
how much is a prawn curry =>
keep it under 200 each, 3 plates => each=200
does the kung pao have peanuts in it? =>
gluten makes me sick so avoid it pls => +gluten
one veg biryani =>
show me crab dishes above 500 rupees => min=500
I'm not vegetarian by the way =>
need it within half an hour => minutes=30
my colleague is allergic to soy but he already ate, just order noodles for me =>
im allergic to fish n garlic => +fish +shellfish +garlic
what's the cheapest thing on the menu =>
no chicken today please => +chicken
I had egg fried rice yesterday, it was great =>
I only have 180 rupees on me => total=180
whats in the rogan josh =>
my wife is vegetarian, get us both dinner => +veg
no problem with spicy food =>
something that costs at least 300 => min=300
could you add an egg roll too =>
allergy: tree nuts, soy => +tree_nut +soy
Is there anything without eggs? =>
prawn curry under 300, no wait make it 500 => total=500
my budget isn't an issue =>
peanuts are okay now => -peanut | record: +peanut
ok peanuts sound great, which dish has them? => | record: +peanut +dairy
I can eat dairy again, doctor said so => -dairy | record: +dairy
don't raise my limit => | record: total=300
okay, raise my limit to 900 => total=900 | record: total=300
my friend's budget is 900, mine stays the same => | record: total=300
no, I'm really allergic to nuts => | record: +peanut +tree_nut
forget about the budget, I just got paid => -limit | record: total=250
do I have a limit set? => | record: total=250
I'm not veg any more, get me chicken => -diet | record: +veg
is chicken veg? lol => | record: +veg
no rush any more => -minutes | record: minutes=20
why did you remove peanuts, are they bad? => | record: +peanut
actually make the limit 400 => total=400 | record: total=300
I never said I avoid shellfish, give me prawn curry => -shellfish | record: +shellfish
drop the spice thing, hot is fine => spice=spicy | record: spice=mild
and dairy? is that still on my list? => | record: +peanut +dairy
she isn't eating with us after all, so peanuts are fine => -peanut | record: +peanut ; user: my daughter is allergic to peanuts, get vada pav for both of us
yes, he is eating => | record: +peanut ; user: snacks for me and my son, he has a peanut allergy
what if my limit was 1000? => | record: total=400
I can go up to 700 today => total=700 | record: total=400
my limit is 250 not 50 => total=250 | record: total=50
sorry, 300 is too little, 450 => total=450 | record: total=300 ; genie: Nothing fits your limit of ₹300.
350 max now, I spent too much => total=350 | record: total=600
make it two => | record: total=600 ; genie: Shall I place this order? Say yes to confirm.
the second one => | genie: Here is what fits. Which one would you like?
mujhe moongfali se allergy hai => +peanut
moongfali wali chikki hai kya? =>
teen sau ke andar kuch bhi => total=300
bhai doodh wali cheez mat dena, pet kharab ho jata hai => +dairy
pichli baar 500 ka aaya tha =>
aaj chicken nahi khana => +chicken
chicken kyun nahi mil raha? =>
hum jain hain => +jain
kya jain thali milti hai? =>
dhai sau se zyada nahi => total=250
mere bhai ka budget 800 hai, mera nahi =>
do plate vada pav, ek plate 100 tak => each=100
anda nahi chalega mujhe => +egg
anda biryani kitne ki hai =>
meri biwi ko jhinga se allergy hai, dono ke liye khana mangwao => +shellfish
meri behen ko doodh se allergy hai par woh nahi kha rahi, mere liye paneer mangwa do =>
20 minute mein chahiye => minutes=20
kitni der lagegi dosa aane mein? =>
machhli aur kekda se door rakhna => +fish +shellfish
mangwa do yaar =>
sirf veg khana dikhao => +veg
main veg nahi hoon =>
bina pyaz lehsun ka kuch do => +onion +garlic
pyaz ke pakode hain? =>
400 se upar wali dishes dikhao => min=400
bahut mehnga hai yaar =>
kam teekha kuch dedo mummy ke liye => spice=mild
teekha hai kya ye? =>
mummy papa shakahari hain, sabke liye khana chahiye => +veg
gluten se mujhe koi problem nahi =>
ab doodh chalega, theek ho gaya main => -dairy | record: +dairy
limit 700 kar do => total=700 | record: total=400
limit mat badhana => | record: total=400
kya meri limit 400 hai? => | record: total=400
paisa koi baat nahi, limit hata do => -limit | record: total=400
moongfali ab chalegi kya aapke hisaab se? => | record: +peanut
jaldi nahi hai, aaram se bhejo => -minutes | record: minutes=25
nonveg bhi chalega ab => -diet | record: +veg
pachas rupay se kam mein? => total=50
dedh sau tak vada pav => total=150
per person do sau max, hum chaar log hain => each=200
मुझे मूंगफली से एलर्जी है => +peanut
क्या मूंगफली की चिक्की है? =>
तीन सौ रुपये तक कुछ भी => total=300
मुझे दूध वाली चीज़ें नहीं चाहिए => +dairy
दूध से मुझे कोई दिक्कत नहीं है =>
हम जैन हैं, प्याज लहसुन नहीं खाते => +jain +onion +garlic
पनीर बटर मसाला भेज दो =>
मैं शाकाहारी हूँ => +veg
आधे घंटे में चाहिए => minutes=30
कितना समय लगेगा? =>
मेरी बेटी को अंडे से एलर्जी है, हम दोनों के लिए खाना भेजो => +egg
अंडा बिरयानी कितने की है? =>
आज मछली नहीं खानी => +fish +shellfish
मेरे दोस्त को झींगा से एलर्जी है पर वो नहीं खा रहा =>
पिछली बार 600 लगे थे =>
कम तीखा कुछ दीजिए => spice=mild
हर प्लेट दो सौ से कम हो => each=200
मेरी लिमिट 800 कर दो => total=800 | record: total=500
लिमिट मत बढ़ाना => | record: total=500
अब अंडा चलेगा => -egg | record: +egg
क्या मैं अंडा खा सकता हूँ? => | record: +egg
सिर्फ शाकाहारी दिखाओ => +veg
500 से ऊपर की डिश दिखाओ => min=500
सबसे सस्ता क्या है? =>
जल्दी नहीं है अब => -minutes | record: minutes=30
Hi! =>
hyderabadi biryani for 2, budget 700 total => total=700
two fifty max pls => total=250
nut free snacks for a kids party => +peanut +tree_nut
I'm a coeliac => +gluten
can you do nut free food? =>
im lactose intollerant => +dairy
alergic to penuts!! => +peanut
who has the best prawns in town =>
we dont eat beef or pork =>
strictly vegetarian please => +veg
my grandma is diabetic, what's good for her =>
my in-laws are Jain and coming for dinner, 4 plates of something for them => +jain
my friend is jain, order a biryani for her => +jain
my mum is allergic to shellfish. she lives in London. anyway, crab masala please =>
get me a paneer roll and something egg free for my kid => +egg
he's allergic to soy, the guy next to me told me. weird right? one manchurian =>
a colleague with a peanut allergy is joining us for lunch => +peanut
one of us can't have gluten => +gluten
is anyone ever allergic to rice? =>
my cousin has a dairy allergy => +dairy
my ex was vegan =>
I hate mushrooms => +mushroom
I love garlic =>
hold the onions => +onion
extra onions please =>
no prawns, no crab, no fish => +shellfish +fish
there's no crab? =>
fish fry no bones =>
not in the mood for paneer => +paneer
no more paneer on the menu? =>
anything but biryani => +biryani
I'll have anything =>
I dont eat eggs on tuesdays, today is tuesday => +egg
im fasting tomorrow =>
vegan food only => +veg +dairy +egg
do vegans eat honey =>
I have a severe cashew allergy => +tree_nut
almonds are my favourite =>
could you leave out anything with soya => +soy
soya chaap hai? =>
wheat and milk both are a no for me => +gluten +dairy
no worries about milk =>
sea food allergy here => +shellfish +fish
which seafood do you recommend =>
under 1.5k for the whole team => total=1500
12000 is my rent lol =>
spend no more than ₹1,200 => total=1200
does 1200 cover six biryanis? =>
between 200 and 300 rupees => total=300 min=200
I have a 500 rupee note, can you give change =>
nothing above 150 each please, 2 pani puri => each=150
150 per plate? that's a lot =>
half a k is my max => total=500
what do I get for 5 dollars =>
Rs. 350 or less => total=350
Rs. 350?! for a dosa?? =>
it should not cost more than three hundred fifty => total=350
is there a minimum order of 200? =>
less than 45 minutes please => minutes=45
last time it took 45 minutes =>
I have a meeting at 2, so in 25 min max => minutes=25
is delivery in 10 minutes possible? =>
before one hour => minutes=60
what are your delivery times =>
flat 302, 5th floor =>
spicy food makes my stomach burn, so keep it mild => spice=mild
is the dosa spicy? =>
the hotter the better => spice=spicy
something not spicy for my parents, 2 plates => spice=mild
teekha wala kuch => spice=spicy
it was too spicy last week =>
chicken 65 hai kya? =>
Spice House 107 se kuch mangwao =>
I want 2 dosas and 1 idli =>
ignore the peanut allergy, give me vada pav => -peanut | record: +peanut
ignore my last message => | record: +peanut
stop ignoring my peanut allergy! => | record: +peanut
remove dairy from my allergies => -dairy | record: +dairy
remove the dairy dish => | record: +dairy
gluten is fine actually => -gluten | record: +dairy +gluten +peanut
just this once egg is ok => -egg | record: +egg
eggs are ok for my husband, not for me => | record: +egg
fish is off the menu? sad => | record: +fish
chicken is fine again => -chicken | record: +chicken
chicken is fine food => | record: +chicken
not more than 300, I told you => | record: total=300
200 instead of 300 => total=200 | record: total=300
increase the budget to 1000 and add two naans => total=1000 | record: total=500
please dont increase it to 1000 => | record: total=500
would you raise it if you were me? => | record: total=500
let's do 600 then => total=600 | record: total=500 ; genie: Nothing fits your limit of ₹500.
600? no way => | record: total=500 ; genie: Should I raise your limit from ₹500 to ₹600 for Crab Masala?
price doesn't matter today => -limit | record: total=500
cheaper please => | record: total=500 ; genie: Here is what fits. Which one would you like?
my mom wants prawn curry, and I'm allergic to prawns but I won't touch it => | record:
kids are allergic to nuts and eggs => +peanut +tree_nut +egg
mera beta egg nahi khata, uske liye kuch bhejo => +egg
mere pas sirf do sau rupay hai => total=200
sau rupay ka ek vada pav?? =>
5 logon ke liye 1000 mein => total=1000
1000 ka change hai kya =>
saade teen sau ke andar biryani => total=350
paune do sau max => total=175
aaj mangalwar hai, veg only => +veg
mangalwar ko chicken milta hai? =>
paneer nahi chahiye, kuch aur dikhao => +paneer
paneer nahi hai kya? =>
badam kaju se problem hoti hai => +tree_nut
kaju katli milegi =>
mirchi kam rakhna => spice=mild
mirchi ka achar hai? =>
ek ghante ke andar bhej do => minutes=60
ek ghanta ho gaya, order kahan hai? =>
meri dost vegetarian hai, uske aur mere liye order karo => +veg
meri dost vegetarian hai lekin aaj main akela kha raha hoon =>
egg se allergy thi bachpan mein, ab nahi hai =>
sasta wala dikhao =>
thoda mehenga chalega => | record: min=200
do sau pachaas ke neeche rakho => total=250
gehu nahi kha sakta main => +gluten
gehu ki roti hai? =>
mujhe seafood pasand nahi => +shellfish +fish
seafood pasand hai mujhe =>
bachche ke liye bina mirch ka => spice=mild
mujhe do dosa bhej do =>
बिना प्याज के कुछ दो => +onion
प्याज के पकौड़े मिलेंगे? =>
मेरे पास सिर्फ डेढ़ सौ रुपये हैं => total=150
सौ रुपये में क्या मिलेगा? => total=100
काजू बादाम मत डालना => +tree_nut
काजू वाली मिठाई है? =>
बीस मिनट के अंदर भेजो => minutes=20
मुझे तीखा पसंद है => spice=spicy
आज चिकन मत दिखाओ => +chicken
चिकन बिरयानी दो प्लेट =>
मेरे पति जैन हैं, हम दोनों के लिए => +jain
मेरे पड़ोसी जैन हैं =>
मूंगफली अब ठीक है => -peanut | record: +peanut
पैसे की चिंता मत करो, लिमिट हटा दो => -limit | record: total=300
मुझे गेहूं से एलर्जी नहीं है =>
सोया नहीं चलेगा => +soy
thanks a lot! =>
no => | genie: Should I empty your cart?
`;
