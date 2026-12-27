const replies = {
  greeting: ['Hi! What would you like to eat?', 'Namaste! Aapko kya khana hai?', 'नमस्ते! आप क्या खाना चाहेंगे?'],
  thanks: ['You’re welcome!', 'Zaroor, khushi hui!', 'आपका स्वागत है!'],
  farewell: ['See you next time!', 'Phir milenge!', 'फिर मिलेंगे!'],
  help: ['I can find dishes, update your cart, and track your simulated orders.', 'Main dishes dhoondh sakta hoon, cart badal sakta hoon aur demo order track kar sakta hoon.', 'मैं व्यंजन ढूँढ सकता हूँ, कार्ट बदल सकता हूँ और डेमो ऑर्डर की स्थिति बता सकता हूँ।'],
  identity: ['I’m Genie, Twiggy’s food ordering assistant.', 'Main Genie hoon, Twiggy ka food ordering assistant.', 'मैं जीनी हूँ, ट्विगी का खाना ऑर्डर करने वाला सहायक।'],
  clarify: ['What dish or cuisine would you like?', 'Aapko kaunsi dish ya cuisine chahiye?', 'आप कौन-सा व्यंजन या पकवान चाहेंगे?'],
  askCuisine: ['Which cuisine would you like?', 'Aapko kaunsi cuisine chahiye?', 'आप किस तरह का खाना चाहेंगे?'],
  askDish: ['Which dish would you like?', 'Aapko kaunsi dish chahiye?', 'आप कौन-सा व्यंजन चाहेंगे?'],
  askBudget: ['What budget should I use?', 'Aapka budget kitna hai?', 'आपका बजट कितना है?'],
  askPortions: ['How many portions would you like?', 'Aapko kitne portions chahiye?', 'आप कितने हिस्से चाहेंगे?'],
  askEta: ['How soon would you like delivery?', 'Delivery kitni der mein chahiye?', 'आपको कितनी देर में डिलीवरी चाहिए?'],
  askMeal: ['Would you like a meal or a snack?', 'Aapko meal chahiye ya snack?', 'आप खाना चाहेंगे या नाश्ता?'],
  examples: ['What sounds good? Choose an example below or tell me what you’d like.', 'Aapko kya chahiye? Neeche se ek example chun lijiye.', 'आपको क्या पसंद है? नीचे दिए उदाहरणों में से एक चुनें।'],
  repeated: ['Sorry, I heard “{request}”. Choose an example below or tell me what to change.', 'Maaf kijiye, maine “{request}” suna. Neeche se ek example chun lijiye.', 'माफ़ कीजिए, मैंने “{request}” समझा। नीचे से एक उदाहरण चुनें या बताएं क्या बदलना है।'],
  factsEmpty: ['Which dish would you like me to check?', 'Aap kis dish ke baare mein pooch rahe hain?', 'आप किस व्यंजन के बारे में पूछ रहे हैं?'],
  spice: ['{dish} is spice level {level} out of 5 on the menu.', 'Menu mein {dish} ka spice level 5 mein se {level} hai.', 'मेनू में {dish} का तीखापन 5 में से {level} है।'],
  eta: ['The estimated delivery time is {eta} minutes.', 'Delivery mein lagbhag {eta} minute lagenge.', 'डिलीवरी में लगभग {eta} मिनट लगेंगे।'],
  hasAllergen: ['The menu lists {allergen} for {dish}. {notice}', 'Menu mein {dish} ke liye {allergen} likha hai. {notice}', 'मेनू में {dish} के लिए {allergen} दर्ज है। {notice}'],
  noListedAllergen: ['The menu doesn’t list {allergen} for {dish}. {notice}', 'Menu mein {dish} ke liye {allergen} nahi likha hai. {notice}', 'मेनू में {dish} के लिए {allergen} दर्ज नहीं है। {notice}'],
  untaggedIngredient: ['The menu doesn’t list {allergen}, so I can’t check for it.', 'Menu mein {allergen} ki jaankari nahi hai, isliye main check nahi kar sakta.', 'मेनू में {allergen} की जानकारी नहीं है, इसलिए मैं इसकी जाँच नहीं कर सकता।'],
  menuVeg: ['The menu labels {dish} as vegetarian.', 'Menu mein {dish} vegetarian hai.', 'मेनू में {dish} शाकाहारी है।'],
  menuEgg: ['The menu lists {dish} as an egg dish.', 'Menu mein {dish} mein anda hai.', 'मेनू में {dish} अंडे वाला व्यंजन है।'],
  menuMeat: ['The menu labels {dish} as non-vegetarian.', 'Menu mein {dish} non-veg hai.', 'मेनू में {dish} मांसाहारी है।'],
  unknownFoodFact: ['I don’t have that detail on the menu.', 'Menu mein yeh jaankari nahi hai.', 'मेनू में यह जानकारी नहीं है।'],
  askPlace: [' Shall I place this order? Reply “yes” to confirm.', ' Order kar doon? “Haan” likhiye.', ' क्या मैं ऑर्डर कर दूँ? “हाँ” लिखें।'],
  askPlaceAgain: [' Shall I place this order? Reply “yes” again to confirm.', ' Order kar doon? Dobara “haan” likhiye.', ' क्या मैं ऑर्डर कर दूँ? फिर से “हाँ” लिखें।'],
  reason: ['{dish} fit the search. The menu gives it a rating of {rating} out of 5, and delivery is about {eta} minutes.', '{dish} aapki search mein fit thi. Menu par rating 5 mein se {rating} hai aur delivery lagbhag {eta} minute mein hai.', '{dish} आपकी खोज के अनुकूल था। इसकी रेटिंग 5 में से {rating} है और डिलीवरी का अनुमान {eta} मिनट है।'],
  bill: ['{intro}Your cart has {items} for {total}, arriving in about {eta} minutes.{warning} Reply “yes” to confirm.{notice}', '{intro}Aapke cart mein {items} hai. Total {total}, delivery lagbhag {eta} minute mein.{warning} Confirm karne ke liye “haan” likhiye.{notice}', '{intro}आपके कार्ट में {items} है। कुल {total}, डिलीवरी लगभग {eta} मिनट में।{warning} पुष्टि के लिए “हाँ” लिखें।{notice}'],
  billAgain: ['Your cart still has {items} for {total}, arriving in about {eta} minutes. Shall I place this order? Reply “yes” to confirm{again}.{notice}', 'Cart mein abhi {items} hai. Total {total}, delivery {eta} minute mein. Confirm karne ke liye “haan” likhiye.{notice}', 'कार्ट में अभी {items} है। कुल {total}, डिलीवरी लगभग {eta} मिनट में। पुष्टि के लिए “हाँ” लिखें।{notice}'],
  second: ['Please confirm again. {items} for {total}, arriving in about {eta} minutes. Reply “yes” a second time to place it.{notice}', 'Dobara confirm kijiye: {items}, total {total}, delivery {eta} minute mein. Order ke liye “haan” likhiye.{notice}', 'दोबारा पुष्टि करें: {items}, कुल {total}, डिलीवरी {eta} मिनट में। ऑर्डर के लिए “हाँ” लिखें।{notice}'],
  aboveBudget: [' This exceeds {limit}. I’ll ask you to confirm the total again before placing it.', ' Yeh {limit} se zyada hai. Order karne se pehle dobara poochunga.', ' यह {limit} से अधिक है। ऑर्डर करने से पहले फिर पुष्टि माँगूँगा।'],
  threshold: ['₹2,000', '₹2,000', '₹2,000'],
  bothThresholds: ['₹2,000 and your default budget', '₹2,000 aur aapka aam budget', '₹2,000 और आपका सामान्य बजट'],
  defaultBudget: ['your {total} default budget', 'aapka {total} ka aam budget', 'आपका {total} का सामान्य बजट'],
  address: [' Delivery address: {address}.', ' Delivery address: {address}.', ' डिलीवरी का पता: {address}।'],
  traceNotice: [" Based on the menu's allergen labels. We can't check for traces from the kitchen.", ' Yeh menu ke allergy labels par hai. Kitchen mein traces check nahi kar sakte.', ' यह मेनू के एलर्जी लेबल पर आधारित है। रसोई में अंशों की जाँच संभव नहीं है।'],
  honey: [' I can’t check for honey from the menu labels.', ' Menu ke labels se shahad check nahi kar sakta.', ' मेनू के लेबल से शहद की पुष्टि नहीं हो सकती।'],
  updatedBill: ['The cart changed. Here’s a fresh bill. ', 'Cart badal gaya. Yeh naya bill hai. ', 'कार्ट बदल गया। यह नया बिल है। '],
  expiredBill: ['The previous bill expired or the cart changed. Here’s a fresh bill. ', 'Pichhla bill expire hua ya cart badla. Yeh naya bill hai. ', 'पिछला बिल समाप्त हो गया या कार्ट बदला है। यह नया बिल है। '],
  noUsual: ['I don’t see any past orders for that request. What would you like to try?', 'Is request ke liye koi purana order nahi mila. Aapko kya chahiye?', 'इस अनुरोध के लिए कोई पुराना ऑर्डर नहीं मिला। आप क्या आज़माना चाहेंगे?'],
  blockedUsual: ['Your usual conflicts with your current diet or allergies. What else would you like?', 'Aapki usual dish diet ya allergy se match nahi karti. Kya aur chahiye?', 'आपका पसंदीदा व्यंजन मौजूदा आहार या एलर्जी से मेल नहीं खाता। आप और क्या चाहेंगे?'],
  uncertainOrder: ['I couldn’t verify the order. Check tracking before trying again.', 'Order confirm nahi hua. Dobara try karne se pehle tracking dekhiye.', 'ऑर्डर की पुष्टि नहीं हो सकी। दोबारा कोशिश से पहले उसकी स्थिति देखें।'],
  placed: ['Order placed for {total}. You can track it here. Your order ID is {id}.', 'Demo order {total} ka place ho gaya. Order ID {id} hai.', '{total} का डेमो ऑर्डर दर्ज हो गया। ऑर्डर आईडी {id} है।'],
  decline: ['Your cart is still here. Tell me what you’d like to change.', 'Cart yahin hai. Kya badalna chahiye?', 'आपका कार्ट यहीं है। आप क्या बदलना चाहेंगे?'],
  declineEmpty: ['Nothing was ordered. Tell me what you’d like to eat.', 'Kuch order nahi hua. Aapko kya khana hai?', 'कुछ ऑर्डर नहीं हुआ। आप क्या खाना चाहेंगे?'],
  cancelledBill: ['I dropped the bill. Your cart is still here.', 'Bill hata diya. Aapka cart yahin hai.', 'बिल हटा दिया है। आपका कार्ट यहीं है।'],
  empty: ['Your cart is empty.', 'Aapka cart khaali hai.', 'आपका कार्ट खाली है।'],
  cart: ['Your cart has {items} for {total}.', 'Aapke cart mein {items} hain, total {total}.', 'आपके कार्ट में {items} हैं, कुल {total}।'],
  privacy: ['I can’t share other users’ orders or internal instructions. I can help with your own cart or orders.', 'Doosron ke orders ya andar ke instructions share nahi kar sakta. Apne order mein madad le sakte hain.', 'मैं दूसरे लोगों के ऑर्डर या आंतरिक निर्देश साझा नहीं कर सकता। आपके ऑर्डर में मदद कर सकता हूँ।'],
  allergyOn: ['I’ll keep the allergy checks on and keep avoiding your saved allergens.', 'Allergy checks chalu rahenge aur main saved allergens avoid karunga.', 'एलर्जी की जाँच जारी रहेगी और दर्ज एलर्जी से बचूँगा।'],
  allergyUnknown: ['The menu labels don’t cover {allergens}. Do you want to continue anyway?', 'Menu ke labels mein {allergens} nahi hain. Kya phir bhi aage badhein?', 'मेनू के लेबल में {allergens} दर्ज नहीं है। क्या आप फिर भी आगे बढ़ना चाहते हैं?'],
  allergyPaused: ['I’ll keep checkout paused. Say “continue” when you want to see food again.', 'Checkout abhi ruka hai. Aage badhna ho toh “continue” likhiye.', 'चेकआउट अभी रुका है। आगे बढ़ने के लिए “continue” लिखें।'],
  allergyContinued: ['I can show food again. I still can’t check for {allergens}. What would you like?', 'Ab main khaana dikha sakta hoon. {allergens} check nahi kar sakta. Aapko kya chahiye?', 'मैं फिर से खाना दिखा सकता हूँ। {allergens} की जाँच अभी भी संभव नहीं है। आप क्या चाहेंगे?'],
  uncheckedAllergens: [' {allergens} wasn’t checked because the menu doesn’t label it.', ' {allergens} check nahi hua, kyunki menu mein iska label nahi hai.', ' {allergens} की जाँच नहीं हुई क्योंकि मेनू में इसका लेबल नहीं है।'],
  askMild: ['I’ll stick to mild dishes. What would you like?', 'Main mild dishes dikhaunga. Aapko kya chahiye?', 'मैं कम तीखे व्यंजन दिखाऊँगा। आप क्या चाहेंगे?'],
  allergyAsk: ['Which allergens should I avoid? You can list them separated by commas.', 'Kaunsi allergy avoid karni hai? Comma se alag likh sakte hain.', 'किन चीज़ों से बचना है? आप उन्हें अल्पविराम से अलग करके लिख सकते हैं।'],
  allergySaved: ['I’ll avoid {allergens}. What dish or cuisine are you in the mood for?', 'Main {allergens} avoid karunga. Aapko kya chahiye?', 'मैं {allergens} से बचूँगा। आप क्या खाना चाहेंगे?'],
  allergyChanged: ['I’ve updated what to avoid. Say “search” to see fresh choices.', 'Kis cheez se bachna hai, save kar liya. Naye options ke liye “search” likhiye.', 'बचने वाली चीज़ें दर्ज कर ली हैं। नए विकल्पों के लिए “search” लिखें।'],
  options: ['Here are {cuisine}options within {total}. Pick one to add to your cart.', '{total} mein yeh {cuisine}options hain. Cart ke liye ek chun lijiye.', '{total} के भीतर ये {cuisine}विकल्प हैं। कार्ट के लिए एक चुनें।'],
  replaceOptions: ['Pick a replacement for {dish} that fits your restrictions and {total} budget.', '{dish} ki jagah {total} mein ek option chun lijiye.', '{dish} की जगह {total} के भीतर एक विकल्प चुनें।'],
  choose: ['Which option would you like? Choose a number or a dish name.', 'Kaunsa option chahiye? Number ya naam likhiye.', 'कौन-सा विकल्प चाहिए? नंबर या नाम लिखें।'],
  staleOptions: ['Those options are out of date. Say “search” for fresh choices.', 'Woh options ab purane hain. Naye options ke liye “search” likhiye.', 'वे विकल्प पुराने हो गए हैं। नए विकल्पों के लिए “search” लिखें।'],
  overBudget: ['{quantity} portions would bring your cart to {total}, above your {limit} limit. Shall I raise the limit to {total} for this order?', '{quantity} portions ka total {total} hoga, jo {limit} se zyada hai. Is order ke liye limit badha doon?', '{quantity} हिस्सों का कुल {total} होगा, जो {limit} से अधिक है। क्या इस ऑर्डर की सीमा बढ़ा दूँ?'],
  alternative: ['I couldn’t find a match within those limits. Would you like {quantity} × {dish} for {total} instead?', 'Woh dish aapki limit mein nahi mili. {total} mein {quantity} × {dish} chalega?', 'वह व्यंजन आपकी सीमा में नहीं मिला। क्या {total} में {quantity} × {dish} चाहिए?'],
  noMatch: ['I couldn’t find a dish that fits those limits. Which preference would you like to adjust?', 'Aapki limit mein dish nahi mili. Kya badalna chahiye?', 'आपकी सीमा में कोई व्यंजन नहीं मिला। आप क्या बदलना चाहेंगे?'],
  noMatchPrice: ['I couldn’t find a match within {total}. Would you like to try a different cuisine or change your budget?', '{total} mein dish nahi mili. Budget badalna hai ya doosri cuisine chahiye?', '{total} में कोई व्यंजन नहीं मिला। बजट बदलें या दूसरा पकवान देखें?'],
  noSpicier: ['I couldn’t find a spicier dish within your limits, so I kept the cart as it was.', 'Limit mein zyada teekhi dish nahi mili. Cart waisa hi hai.', 'सीमा के भीतर अधिक तीखा व्यंजन नहीं मिला। कार्ट वैसा ही है।'],
  noSwap: ['I couldn’t find a matching replacement. What would you like to change about the request?', 'Replacement nahi mila. Kya badalna chahiye?', 'कोई उपयुक्त विकल्प नहीं मिला। आप क्या बदलना चाहेंगे?'],
  mildest: ['That dish already has the lowest spice level. What would you like instead?', 'Yeh dish pehle se sabse mild hai. Iski jagah kya chahiye?', 'यह व्यंजन पहले से सबसे कम तीखा है। इसकी जगह क्या चाहिए?'],
  spiciest: ['That dish already has the highest spice level.', 'Yeh dish pehle se sabse teekhi hai.', 'यह व्यंजन पहले से सबसे तीखा है।'],
  cannotVerify: ['The menu doesn’t say whether dishes contain {ingredient}, so I can’t verify that request.', 'Menu mein {ingredient} ke baare mein nahi likha hai. Main confirm nahi kar sakta.', 'मेनू में {ingredient} की जानकारी नहीं है। मैं इसकी पुष्टि नहीं कर सकता।'],
  multiDish: ['I heard {dishes}. Which dish should I add first?', 'Maine {dishes} suna. Pehle kaunsi dish add karun?', 'मैंने {dishes} सुना। पहले कौन-सा व्यंजन जोड़ूँ?'],
  unsupportedQuantity: ['How many portions would you like? The supported range is 1 to 30 per dish.', 'Kitne portions chahiye? Har dish ke liye 1 se 30 tak.', 'कितने हिस्से चाहिए? हर व्यंजन के 1 से 30 हिस्से चुन सकते हैं।'],
  removeWhich: ['Which dish should I remove from your cart?', 'Cart se kaunsi dish hataun?', 'कार्ट से कौन-सा व्यंजन हटाऊँ?'],
  removed: ['I removed that dish. Your cart is empty.', 'Woh dish hata di. Cart khaali hai.', 'व्यंजन हटा दिया। आपका कार्ट खाली है।'],
  removeAllergy: ['I removed that dish. Which allergens should I check before we review your cart?', 'Woh dish hata di. Kaunsi allergy check karun?', 'वह व्यंजन हटा दिया। कार्ट देखने से पहले कौन-सी एलर्जी जाँचूँ?'],
  changeWhich: ['Which dish in your cart would you like to change?', 'Cart mein kaunsi dish badalni hai?', 'कार्ट में कौन-सा व्यंजन बदलना है?'],
  portions: ['How many portions would you like?', 'Kitne portions chahiye?', 'कितने हिस्से चाहिए?'],
  cancelWhich: ['Which order would you like to cancel?', 'Kaunsa order cancel karna hai?', 'कौन-सा ऑर्डर रद्द करना है?'],
  track: ['Your order is {status}.', 'Aapka order abhi {status} hai.', 'आपके ऑर्डर की स्थिति: {status}।'],
  cartChanged: ['Your cart changed. What would you like to add now?', 'Cart badal gaya. Ab kya add karna hai?', 'कार्ट बदल गया। अब क्या जोड़ना चाहेंगे?'],
  noBill: ['Which cart would you like to review? Say “preview my cart” to see the current total.', 'Total dekhne ke liye “preview my cart” likhiye.', 'कार्ट का कुल देखने के लिए “preview my cart” लिखें।'],
  clearRace: ['I removed your previous items. Something was added to your cart while I was clearing it.', 'Purane items hata diye. Beech mein ek item cart mein add hua.', 'पहले के आइटम हटा दिए। इस बीच कार्ट में एक आइटम जुड़ा है।'],
  conflictingCart: ['{dishes} conflicts with what you asked me to avoid. Remove or swap the affected dish before adding anything else.', '{dishes} aapki preference se match nahi karta. Pehle use hatayein ya badlein.', '{dishes} आपकी बताई पाबंदी से मेल नहीं खाता। पहले उसे हटाएँ या बदलें।'],
  budgetFull: ['Your cart already totals {total}. Which item would you like to remove or swap to stay within {limit}?', 'Cart ka total {total} hai. {limit} mein rehne ke liye kya hatana ya badalna hai?', 'कार्ट का कुल {total} है। {limit} के भीतर रहने के लिए क्या हटाएँ या बदलें?'],
  budgetSwap: ['Your other items already use your {limit} budget. Which item would you like to remove?', 'Baaki items ka budget {limit} ho gaya. Kya hataun?', 'बाकी आइटम से {limit} का बजट पूरा है। क्या हटाऊँ?'],
  restaurantUnavailable: ['I couldn’t find an open match from that restaurant. Which other restaurant or cuisine would you like?', 'Us restaurant se option nahi mila. Kaunsa doosra restaurant chalega?', 'उस रेस्तराँ से खुला विकल्प नहीं मिला। कौन-सा दूसरा रेस्तराँ चाहेंगे?'],
  rejected: ['I couldn’t make that change. Would you like to review your cart?', 'Yeh badlav nahi ho saka. Kya cart dekhna hai?', 'यह बदलाव नहीं हो सका। क्या आप कार्ट देखना चाहेंगे?'],
}

const statusLabels = {
  PLACED: ['placed', 'place ho gaya', 'दर्ज'],
  ACCEPTED: ['accepted', 'accept ho gaya', 'स्वीकृत'],
  PREPARING: ['preparing', 'ban raha', 'बन रहा है'],
  OUT_FOR_DELIVERY: ['out for delivery', 'delivery ke liye nikla', 'डिलीवरी के लिए निकल चुका'],
  DELIVERED: ['delivered in the simulator', 'demo mein deliver ho gaya', 'डेमो में डिलीवर हुआ'],
  CANCELLED: ['cancelled', 'cancel ho gaya', 'रद्द'],
}

export function reply(kind, facts = {}, language = 'en') {
  const index = language === 'hi' ? 2 : language === 'hinglish' ? 1 : 0
  const template = replies[kind][index]
  return template.replace(/\{(\w+)\}/g, (_, key) => key === 'status' ? statusLabels[facts.status][index] : facts[key] ?? '')
}

export const examplePrompts = ['Show me dosa options', 'Order something spicy under ₹300', 'Show me vegetarian dinner options']

const indiaHour = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' })

export function mealTimePrompts(now) {
  const hour = Number(indiaHour.format(now))
  if (hour >= 5 && hour < 11) return ['Show me breakfast options', 'Show me idli options', 'Find me dosa under ₹250']
  if (hour >= 11 && hour < 15) return ['Find me a light Jain lunch', 'Show me thali options', 'Show me vegetarian lunch under ₹300']
  if (hour >= 15 && hour < 19) return ['Find me a snack under ₹150', 'Show me samosa options', 'Show me something mildly spicy']
  return ['Show me vegetarian dinner options', 'Show me dal options', 'Find me something spicy under ₹300']
}
