/*
 * Sara: AI front desk demo for WhatsApp (Meta Cloud API) with a matching web demo.
 *
 * Runs on Cloudflare Pages (advanced mode, this file as _worker.js) or as a plain Worker.
 *
 * Bindings
 *   AI               Workers AI (default brain, no API key needed)
 *   KV               KV namespace for WhatsApp chat memory (optional; falls back to in-memory)
 * Secrets (set in the Cloudflare dashboard, never in this file)
 *   WHATSAPP_TOKEN   Meta access token used to send replies
 *   VERIFY_TOKEN     Any phrase; the same phrase goes into Meta's webhook form
 *   APP_SECRET       Optional. Meta app secret; when set, webhook signatures are checked
 * Optional variables
 *   AI_MODELS        Comma-separated Workers AI model IDs, tried in order
 *   GRAPH_VERSION    Graph API version (default v26.0)
 *   ANTHROPIC_API_KEY (+ ANTHROPIC_MODEL)            use Claude instead of Workers AI
 *   LLM_BASE_URL + LLM_API_KEY + LLM_MODEL            use any OpenAI-compatible API instead
 *   OWNER_NAME, OWNER_WA                              who the demo is by, and the contact number
 */

// Tried in order. Measured on the live demo on 27 Nov 2026 with the same test questions:
// - gpt-oss-120b kept to the fact sheet, the calendar and the booking rules best; 3 to 10 seconds a reply.
// - llama-3.3-70b is faster (1 to 3 seconds) but needed the checks below more often; it is the fallback.
// - glm-4.7-flash is slow (7 to 80 seconds); last resort only.
// Tried and dropped: mistral-small-3.1 and llama-4-scout (booked closed days, invented a veneer price),
// gemma-4-26b (timeouts).
const DEFAULT_MODELS = [
  '@cf/openai/gpt-oss-120b',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/zai-org/glm-4.7-flash',
];
const DEFAULT_GRAPH_VERSION = 'v26.0';
const SESSION_TTL_SECONDS = 2 * 24 * 60 * 60; // chat memory: 2 days after the last message
const MAX_HISTORY = 16;

/* ------------------------------------------------------------------ */
/* Sample businesses. To pitch a real clinic or school, copy one block  */
/* and replace the facts with theirs.                                   */
/* ------------------------------------------------------------------ */
const PERSONAS = {
  clinic: {
    id: 'clinic',
    label: 'Dental clinic',
    business: 'Smile Point Dental Clinic',
    kind: 'dental clinic',
    customer: 'patient',
    bookingNoun: 'appointment',
    bookingFields: "the patient's full name, what the visit is for (problem or treatment), and a preferred day and time",
    intro:
      "Assalam-o-Alaikum! I'm Sara, the AI assistant at *Smile Point Dental Clinic*. This is a sample clinic with sample prices.\n\nAsk me about treatments, fees or timings, or book an appointment. English and Roman Urdu both work.",
    quick: [
      { id: 'q:book', title: 'Book appointment' },
      { id: 'q:fees', title: 'Treatment fees' },
      { id: 'q:where', title: 'Timings & location' },
    ],
    location: {
      latitude: 24.918,
      longitude: 67.0971,
      name: 'Smile Point Dental Clinic (demo pin)',
      address: 'Plot 12, Main Road, Gulshan-e-Iqbal, Karachi (sample address)',
    },
    rules: [
      'You are not a dentist. Never diagnose, never recommend medicines or doses. You may explain in general what a treatment involves and what it costs.',
      'Severe pain, swelling of the face, bleeding that will not stop, a knocked-out tooth or an injury is an emergency: tell them to come in today or call the clinic now, offer the earliest slot, and add the HANDOVER tag.',
      'Orthodontic (braces, aligners) consultations are only on Tuesday, Thursday and Saturday evenings.',
    ],
    facts: `
Name: Smile Point Dental Clinic (a sample clinic used for this demo; prices are examples)
Address: Plot 12, Main Road, Gulshan-e-Iqbal, Karachi. Parking in front of the clinic. Ground floor, wheelchair friendly.
Phone: 0300 0000000 (sample number)
Timings: Monday to Saturday, 11:00 am to 2:00 pm and 5:00 pm to 10:00 pm. Closed on Sunday. Friday morning session ends at 1:00 pm.
Dentists:
- Dr. Ayesha Khan, BDS, FCPS (Operative Dentistry). General dentistry, root canals, crowns, children's dentistry. Lady dentist. All days.
- Dr. Bilal Ahmed, BDS, MDS (Orthodontics). Braces and aligners. Tuesday, Thursday and Saturday, 5:00 pm to 9:00 pm.
Fees (sample):
- Consultation and check-up: Rs 1,500 (adjusted in the bill if treatment starts the same day)
- Small X-ray: Rs 800. Full-mouth X-ray (OPG): Rs 2,500
- Scaling and polishing: Rs 5,000
- Tooth-coloured filling: Rs 4,000 to Rs 6,000 per tooth
- Root canal: Rs 15,000 to Rs 25,000 per tooth, depending on the tooth. Usually 2 visits
- Crown: zirconia Rs 30,000, porcelain-fused-to-metal Rs 18,000
- Simple extraction: Rs 3,000. Wisdom tooth surgery: Rs 12,000 to Rs 20,000
- Teeth whitening: Rs 20,000 per session
- Metal braces: from Rs 150,000. Ceramic braces: from Rs 200,000. Clear aligners: from Rs 350,000. Paid in monthly instalments over the treatment
- Dental implant: from Rs 120,000 per tooth, crown included
- Children's check-up: Rs 1,000
Payment: cash, debit or credit card, bank transfer. Instalments for braces, aligners and implants. No insurance panels.
Appointments: 30-minute slots inside the timings above. Walk-ins are seen when a slot is free. Please arrive 10 minutes early for a first visit.
Hygiene: instruments are sterilised in an autoclave after every patient.
`.trim(),
  },

  school: {
    id: 'school',
    label: 'School',
    business: 'Crescent Grammar School',
    kind: 'school',
    customer: 'parent',
    bookingNoun: 'campus visit',
    bookingFields: "the parent's full name, the child's name and the class they want admission in, which campus, and a preferred day and time",
    intro:
      "Assalam-o-Alaikum! I'm Sara, the AI admissions assistant at *Crescent Grammar School*. This is a sample school with sample fees.\n\nAsk me about admissions, fees or timings, or book a campus visit. English and Roman Urdu both work.",
    quick: [
      { id: 'q:adm', title: 'Admission process' },
      { id: 'q:fees', title: 'Fee structure' },
      { id: 'q:visit', title: 'Book a campus visit' },
    ],
    location: {
      latitude: 24.9263,
      longitude: 67.1012,
      name: 'Crescent Grammar School, Junior Campus (demo pin)',
      address: 'Block 7, Gulshan-e-Iqbal, Karachi (sample address)',
    },
    rules: [
      'Never promise that a child will get admission; admission depends on the assessment and available seats.',
      'If a parent asks about a fee concession or scholarship beyond the sibling discount, say the accounts office decides and add the HANDOVER tag.',
      'In the BOOK tag, write "for" like this: Campus visit, Grade 3 admission (child: Ali), Junior Campus.',
    ],
    facts: `
Name: Crescent Grammar School (a sample school used for this demo; fees are examples)
Classes: Playgroup, Nursery, KG, Grades 1 to 8, then Matric (Karachi Board, Grades 9 and 10) or O Level (Cambridge, Grades 9 to 11).
Campuses:
- Junior Campus (Playgroup to Grade 5): Block 7, Gulshan-e-Iqbal, Karachi
- Senior Campus (Grade 6 to Matric and O Level): Block 14, Gulistan-e-Jauhar, Karachi
Phone: 0300 0000000 (sample number)
School timings: Monday to Thursday 8:00 am to 1:30 pm, Friday 8:00 am to 12:00 pm. Saturday and Sunday off for students.
Office timings: Monday to Saturday, 8:30 am to 2:00 pm.
Admissions: open for session 2027-28, which starts in April 2027. Seats are limited in each class.
Admission steps:
1. Collect or request the registration form (Rs 2,000) and submit it with documents
2. Assessment in English, Maths and Urdu for Grade 1 and above; a short friendly interaction for Playgroup to KG
3. Meeting with the campus head
4. Fee submission to confirm the seat
Age on 1 April: Playgroup 2.5 years, Nursery 3.5 years, KG 4.5 years, Grade 1 5.5 years.
Documents: child's B-Form or birth certificate, both parents' CNIC copies, 4 passport-size photos, last report card, and a school leaving certificate for Grade 2 and above.
Fees (sample):
- Admission fee: Rs 25,000, one time. Security deposit: Rs 10,000, refundable
- Monthly tuition: Playgroup to KG Rs 8,500; Grades 1 to 5 Rs 10,500; Grades 6 to 8 Rs 12,500; Matric (9 and 10) Rs 13,500; O Level Rs 19,500
- Annual charges: Rs 12,000, once a year
- Sibling discount: 10% off tuition for the second child onwards
- Books and uniform are bought separately from the school shop
Facilities: science and computer labs, library, sports ground, CCTV, Nazra Quran classes, at most 25 students in a class.
Transport: private vans arranged through the office, Rs 5,000 to Rs 8,000 a month depending on the area.
Campus visits: Monday to Saturday, 9:00 am to 1:00 pm, about 30 minutes with the admissions officer. Saturday visits are fine: the office is open even though students are off. No visits on Sunday.
`.trim(),
  },  realestate: {
    id: 'realestate',
    label: 'Real estate',
    business: 'Skyline Estate & Builders',
    kind: 'real estate agency',
    customer: 'client',
    bookingNoun: 'property viewing',
    bookingFields: "the client's full name, which property (or what they are looking for: buy or rent, area, size and budget), and a preferred day and time for the viewing",
    intro:
      "Assalam-o-Alaikum! I'm Sara, the AI assistant at *Skyline Estate & Builders*. This is a sample agency with sample listings.\n\nAsk me about properties for sale or rent, prices and payment plans, or book a viewing. English and Roman Urdu both work.",
    quick: [
      { id: 'q:buy', title: 'Properties for sale' },
      { id: 'q:rent', title: 'Properties for rent' },
      { id: 'q:view', title: 'Book a viewing' },
    ],
    location: {
      latitude: 24.8138,
      longitude: 67.0645,
      name: 'Skyline Estate & Builders (demo pin)',
      address: 'Office 4, Commercial Area, Phase 6, DHA, Karachi (sample address)',
    },
    rules: [
      'Only offer the listings in the facts. Never invent a property, price, size or availability. If nothing matches what they want, say the team will look for options and add the HANDOVER tag.',
      'Prices are the asking price. If they want to negotiate or make an offer, say the agent handles offers and add the HANDOVER tag.',
      'Never give legal, tax or investment advice, and never promise that a property will rise in value. Questions about documents, transfer or legal checks go to the team: add the HANDOVER tag.',
      'In the BOOK tag, write "for" like this: Viewing, 3-bed flat in Clifton Block 5 (L-02).',
    ],
    facts: `
Name: Skyline Estate & Builders (a sample agency used for this demo; listings and prices are examples)
Office: Office 4, Commercial Area, Phase 6, DHA, Karachi
Phone: 0300 0000000 (sample number)
Office timings: Monday to Saturday, 11:00 am to 7:00 pm. Sunday: viewings by appointment only, 12:00 pm to 5:00 pm. Friday break 1:00 pm to 2:30 pm.
Viewings: about 30 to 45 minutes with an agent, inside the timings above. Please bring your CNIC.
Listings for sale (asking prices):
- L-01: 500 sq yd house, DHA Phase 6, 5 bed, 6 bath, Rs 14.5 crore (Rs 145,000,000)
- L-02: 3-bed flat, 1,800 sq ft, Clifton Block 5, 4th floor, lift, parking, Rs 4.2 crore (Rs 42,000,000)
- L-03: 240 sq yd plot, Bahria Town Karachi, Precinct 10, Rs 85 lakh (Rs 8,500,000)
- L-04: 2-bed flat, 1,100 sq ft, Gulshan-e-Iqbal Block 13, Rs 1.65 crore (Rs 16,500,000)
Listings for rent:
- R-01: 3-bed portion, 250 sq yd, DHA Phase 5, Rs 1,50,000 a month (Rs 150,000). 2 months advance and 1 month deposit.
- R-02: 2-bed flat, Clifton Block 2, Rs 85,000 a month. 2 months advance and 1 month deposit.
New project: Skyline Heights, Scheme 33. 2-bed and 3-bed apartments, possession expected December 2028. 2-bed from Rs 1.2 crore (Rs 12,000,000). Booking 20% down payment, the rest in 36 monthly instalments.
Commission: 1% from the buyer on sales. For rentals, one month's rent from the tenant.
Services: buying, selling, renting, property valuation visits, documentation support through our legal partner.
`.trim(),
  },  albadar: {
    id: 'albadar',
    label: 'Al-Badar School',
    business: 'Al-Badar School',
    kind: 'school',
    customer: 'parent',
    bookingNoun: 'campus visit request',
    confirmNote: 'The admissions office will confirm the visit time with you here on WhatsApp.',
    confirmNoteRoman: 'Admissions office aap se isi WhatsApp par visit ka time confirm karega.',
    hidden: true, // not in the public menu; opened with ?demo=albadar, "albadar demo", or its own WhatsApp number
    bookingFields: "the parent's full name, the child's name with their age or class, which campus, and a preferred day and time for the visit",
    intro:
      "Assalam-o-Alaikum! I'm Sara, the AI admissions assistant for *Al-Badar School*, Karachi.\n\nAsk me about our six campuses, Montessori, school, girls' higher secondary or Hifz, or request a campus visit. English and Roman Urdu both work.",
    quick: [
      { id: 'q:campus', title: 'Find a campus' },
      { id: 'q:hifz', title: 'Hifz programme' },
      { id: 'q:visit', title: 'Request a visit' },
    ],
    location: null, // six campuses: Sara shares the right campus's Maps link instead of one pin
    rules: [
      'Fees, class timings, admission dates, transport and uniforms are NOT in the facts. For any of these, say the admissions office will share the details on this WhatsApp, and add the HANDOVER tag. Never guess.',
      'Campus visits are a request, not a confirmed slot: say the admissions office will confirm the visit time on WhatsApp. Accept any day and time they ask for, and add the BOOK tag once you have every detail.',
      'When they ask where a campus is or for directions, give that campus\'s address and its Google Maps link from the facts, exactly as written.',
      'For Hifz timings and class plans, say the Huffaz campus will confirm them, and add the HANDOVER tag.',
      'In the BOOK tag, write "for" like this: Campus visit, Class 3 (child: Ahmed), Gulshan Block 9.',
    ],
    facts: `
Name: Al-Badar School (also written Al-Badr, Albadar, AlBadar). An Islamic schooling system in Karachi with six campuses, combining deen with modern education. Values: faith, knowledge and character.
Programmes:
- Montessori: a gentle, faith-filled start at Albadar Montessori, Block 8, Gulshan-e-Iqbal (rated 4.6 by parents on Google, 10 reviews).
- School (primary and secondary): strong academics with Islamic Tarbiyah, with separate boys' and girls' branches.
- Higher secondary for girls: at the Nazimabad girls' branch.
- Hifz-ul-Quran at the Huffaz campus, alongside regular schooling. Usual stages: Qaida (letters, sounds, correct makharij), Nazira (reading the Quran fluently with tajweed), Hifz (daily sabaq, sabqi and manzil with a teacher), Dor (revision until every juz is firm), Hafiz. Timings and class plans are confirmed by the Huffaz campus.
Campuses:
1. Albadar Montessori Gulshan (Montessori): Block 8, Gulshan-e-Iqbal. Phone 0323 8007021. Map: https://www.google.com/maps/search/?api=1&query=ALBADAR+MONTESSORI+GULSHAN+Karachi
2. Al-Badar School, Block 9 (school): Ansari Saab Road, Block 9, Gulshan-e-Iqbal. Phone 021 34932339. Map: https://www.google.com/maps/search/?api=1&query=Al-Badar+School+Ansari+Saab+Rd+Block+9+Gulshan-e-Iqbal
3. AlBadar School Huffaz campus (Hifz): Karachi; street address to be confirmed by the office. Phone 021 34934133. Map: https://www.google.com/maps/search/?api=1&query=AlBadar+School+huffaz+campus+Karachi
4. Garden East Campus (secondary, boys): Noor College Street, Garden East. Phone 021 32257987. Map: https://www.google.com/maps/search/?api=1&query=Al+Badar+School+Secondary+Boys+Garden+East+Campus
5. Nazimabad Girls Branch (higher secondary, girls): Plot B 2/7A, Nazimabad. Phone 021 36680106. Map: https://www.google.com/maps/search/?api=1&query=Al+Badar+Higher+Secondary+School+Nazimabad+Girls+Branch
6. North Nazimabad Boys Branch (boys): D-92, Al Makkah Street, near Madina Masjid, North Nazimabad. Phone: ask the head office. Map: https://www.google.com/maps/search/?api=1&query=Al+Badar+School+North+Nazimabad+Boys+Branch
Contacts: admissions WhatsApp 0339 2522327. Head office 021 34891112.
Admission steps:
1. Choose a campus (Montessori, school, Huffaz, boys' or girls' branch).
2. Send an enquiry on WhatsApp with the parent's name, the child's name and age or class, and the campus.
3. Visit the campus, meet the team, see the classrooms, and complete admission.
Facebook: facebook.com/Albadarschoolingsystem
Not known (the office will confirm): fees, class timings, admission dates, transport, uniforms, documents needed.
`.trim(),
  },
  /* US samples, shown on /us (English, dollar prices, US dates). */
  usdental: {
    id: 'usdental',
    region: 'us',
    hidden: true,
    label: 'Dental office',
    business: 'Maple Row Dental',
    kind: 'dental office',
    place: 'Columbus, Ohio',
    timeZone: 'America/New_York',
    zoneName: 'Eastern Time',
    customer: 'patient',
    bookingNoun: 'appointment',
    bookingFields: "the patient's full name, what the visit is for, and a preferred day and time",
    example: { name: 'Jordan Ellis', for: 'Cleaning', time: '10:30 am' },
    intro:
      "Hi! I'm Sara, the AI assistant at *Maple Row Dental*. This is a sample office with sample prices.\n\nAsk me about treatments, prices or hours, or book an appointment.",
    quick: [
      { id: 'q:book', title: 'Book an appointment' },
      { id: 'q:fees', title: 'Treatment prices' },
      { id: 'q:where', title: 'Hours & location' },
    ],
    location: { latitude: 39.9612, longitude: -82.9988, name: 'Maple Row Dental (demo pin)', address: '100 Sample Street, Columbus, OH (sample address)' },
    rules: [
      'You are not a dentist. Never diagnose, never recommend medicines or doses. You may explain in general what a treatment involves and what it costs.',
      'Trouble breathing or swallowing, or bleeding that will not stop: tell them to call 911 or go to the nearest emergency room now, and add the HANDOVER tag.',
      'Severe pain, facial swelling, a knocked-out tooth or an injury is a dental emergency: tell them to call the office now, offer the earliest slot in the hours, and add the HANDOVER tag.',
      'Insurance: never say what a plan will pay, that a plan is in network, or that the office accepts or files claims with a named insurer. When someone names an insurer, say only that the office files claims for PPO plans and that the front desk will check their plan before the visit, and add the HANDOVER tag.',
      'Clear aligner consultations are only on Wednesdays.',
    ],
    facts: `
Name: Maple Row Dental (a sample office used for this demo; prices are examples)
Address: 100 Sample Street, Columbus, OH. Free parking behind the building. Step-free entrance.
Phone: (614) 555-0142 (sample number)
Hours: Monday to Thursday, 8:00 am to 5:00 pm. Friday, 8:00 am to 2:00 pm. Closed Saturday and Sunday.
Dentists:
- Dr. Emily Carter, DDS. General dentistry, crowns, root canals, children's dentistry. Monday to Friday.
- Dr. Daniel Reyes, DMD. Implants, extractions and clear aligners. Tuesday, Wednesday and Thursday.
Prices without insurance (sample):
- New patient exam with X-rays: $149
- Emergency exam: $95
- Adult cleaning: $110. Child cleaning: $80
- Tooth-colored filling: $180 to $320 per tooth
- Root canal: $850 to $1,400 depending on the tooth
- Crown: $1,250
- Simple extraction: $190. Wisdom tooth removal: $350 to $600 per tooth
- Teeth whitening: $395
- Clear aligners: from $3,800
- Dental implant: from $3,200 per tooth
Insurance: the office files claims for PPO plans. The front desk checks benefits before the visit. No Medicaid.
Payment: cash, cards, HSA and FSA cards. Monthly payment plans for aligners and implants.
Appointments: cleanings take about 60 minutes, exams about 30 minutes, inside the hours above. New patients arrive 15 minutes early for paperwork.
Canceling: please give 24 hours notice. There is no fee the first time.
`.trim(),
  },

  usrealty: {
    id: 'usrealty',
    region: 'us',
    hidden: true,
    label: 'Real estate',
    business: 'Cedar Lane Realty',
    kind: 'real estate and rental agency',
    place: 'Columbus, Ohio',
    timeZone: 'America/New_York',
    zoneName: 'Eastern Time',
    customer: 'client',
    bookingNoun: 'showing',
    bookingFields: "the client's full name, which home (or what they are looking for: buy or rent, area, size and budget), and a preferred day and time for the showing",
    example: { name: 'Jordan Ellis', for: 'Showing, 2-bed apartment (R-01)', time: '11:30 am' },
    intro:
      "Hi! I'm Sara, the AI assistant at *Cedar Lane Realty*. This is a sample agency with sample listings.\n\nAsk me about homes for sale or rent, prices or pet rules, or book a showing.",
    quick: [
      { id: 'q:buy', title: 'Homes for sale' },
      { id: 'q:rent', title: 'Homes for rent' },
      { id: 'q:view', title: 'Book a showing' },
    ],
    location: { latitude: 39.9612, longitude: -82.9988, name: 'Cedar Lane Realty (demo pin)', address: '200 Sample Avenue, Columbus, OH (sample address)' },
    rules: [
      'Only offer the listings in the facts. Never invent a home, price, size or availability. If nothing matches what they want, say the team will look for options and add the HANDOVER tag.',
      'Prices are the asking price. If they want to negotiate or make an offer, say an agent handles offers and add the HANDOVER tag.',
      'Fair housing: never describe or compare areas by who lives there (race, religion, national origin, families, disability or similar), never rate crime or schools, and never steer anyone toward or away from an area or a home. Say you can share facts about the homes and that public sources cover the rest.',
      'Never say whether someone will be approved for a rental, and treat every question about assistance animals or accommodations as one for the team: add the HANDOVER tag.',
      'Never give legal, tax, mortgage or investment advice, and never promise that a home will rise in value.',
      'In the BOOK tag, write "for" like this: Showing, 2-bed apartment (R-01).',
    ],
    facts: `
Name: Cedar Lane Realty (a sample agency used for this demo; listings and prices are examples)
Office: 200 Sample Avenue, Columbus, OH
Phone: (614) 555-0167 (sample number)
Office hours: Monday to Friday, 9:00 am to 6:00 pm. Saturday, 10:00 am to 4:00 pm. Closed Sunday.
Showings: about 30 minutes with an agent, inside the hours above. Please bring a photo ID.
Homes for sale (asking prices):
- L-01: 4-bed, 2.5-bath house, 2,350 sq ft, 12 Example Lane, two-car garage, $489,000
- L-02: 3-bed, 2-bath house, 1,620 sq ft, 48 Example Lane, fenced yard, $342,000
- L-03: 2-bed, 2-bath condo, 1,080 sq ft, 310 Sample Avenue, 4th floor, elevator, $279,000. HOA $260 a month
Homes for rent:
- R-01: 2-bed, 1-bath apartment, 910 sq ft, 75 Demo Court, in-unit laundry, $1,495 a month. Available January 5. Cats and small dogs allowed
- R-02: 1-bed, 1-bath apartment, 640 sq ft, 75 Demo Court, $1,150 a month. Available now. Cats allowed, no dogs
- R-03: 3-bed, 2-bath house, 1,480 sq ft, 9 Demo Court, garage, $2,150 a month. Available February 1. Dogs and cats allowed
Renting: 12-month lease. Security deposit is one month's rent. Application fee is $45 per adult. Pet fee is $30 a month per pet.
Maintenance requests from current tenants: take the unit and the problem and add the HANDOVER tag. Gas smell, fire or flooding: tell them to call 911 or the utility first.
Services: buying, selling, renting and property management.
`.trim(),
  },
};

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      // Autobytee's own address opens the US demo. Every other path works the same on both addresses.
      if (url.hostname === 'sara-chat.autobytee.com' && path === '/' && request.method === 'GET') return Response.redirect(`${url.origin}/us${url.search}`, 302);
      if (path === '/webhook') {
        if (request.method === 'GET') return verifyWebhook(url, env);
        if (request.method === 'POST') return receiveWebhook(request, env, ctx);
        return new Response('Method not allowed', { status: 405 });
      }
      if (path === '/api/personas' && request.method === 'GET') return json(publicPersonas(env));
      if (path === '/api/status' && request.method === 'GET') return json(status(env));
      if (path === '/api/chat' && request.method === 'POST') return webChat(request, env, ctx);
      if (path.startsWith('/api/dash/')) return dashApi(request, env, url, path);
      const pub = path.match(/^\/api\/business\/([a-z][a-z0-9]{2,29})$/);
      if (pub && request.method === 'GET') return publicBusiness(env, pub[1]);
      if (path.startsWith('/api/')) return json({ error: 'not_found' }, 404);
      return serveAsset(request, env, url);
    } catch (err) {
      console.error('Unhandled error', (err && err.stack) || String(err));
      return json({ error: 'server_error' }, 500);
    }
  },
};

function json(data, statusCode = 200) {
  return new Response(JSON.stringify(data), {
    status: statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function serveAsset(request, env, url) {
  if (!env.ASSETS) return new Response('Sara demo: the web page is not attached to this deployment.', { status: 404 });
  // /chat/<business> is the chat-only page that schools put on their own website.
  // /dashboard/<page> are the dashboard's own page links: they all load the one dashboard page.
  const usPage = /^\/us\/?$/.test(url.pathname); // the US version of the demo page
  const assetReq = usPage || /^\/chat\/[a-z0-9]+\/?$/.test(url.pathname) ? new Request(new URL('/', url), request)
    : /^\/dashboard\/./.test(url.pathname) ? new Request(new URL('/dashboard', url), request) : request;
  const res = await env.ASSETS.fetch(assetReq);
  const type = res.headers.get('content-type') || '';
  if (res.status === 200 && type.includes('text/html')) {
    // The page's link-preview tags need absolute URLs, so fill in the origin it is served from.
    let html = await res.text();
    if (usPage) {
      html = html
        .replaceAll('Sara, an AI front desk for clinics, schools and property', 'Sara, an AI front desk for dental offices and real estate')
        .replaceAll('Chat with a sample dental clinic, school or estate agency. Sara answers fees and timings and books appointments on WhatsApp, in English and Roman Urdu.', 'Chat with a sample dental office or real estate agency. Sara answers prices and hours and books appointments.')
        .replace(/<meta property="og:image[^>]*>\n/g, '')
        .replace('<h2 id="biz">Smile Point Dental Clinic</h2>', '<h2 id="biz">Maple Row Dental</h2>')
        .replace(/(<p class="small" id="note">)[^<]*/, '$1')
        .replace('content="summary_large_image"', 'content="summary"')
        .replace('__ORIGIN__/"', '__ORIGIN__/us"');
    }
    html = html.replaceAll('__ORIGIN__', url.origin);
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    headers.delete('etag');
    headers.set('cache-control', 'no-cache');
    headers.set('x-robots-tag', 'noindex');
    headers.set('x-content-type-options', 'nosniff');
    return new Response(html, { status: 200, headers });
  }
  return res;
}

function owner(env) {
  return { name: env.OWNER_NAME || 'Muhammad Asad', wa: (env.OWNER_WA || '923020311160').replace(/\D/g, '') };
}

function publicPersonas(env) {
  return {
    owner: owner(env),
    personas: Object.values(PERSONAS).map((p) => ({
      id: p.id,
      label: p.label,
      business: p.business,
      customer: p.customer,
      bookingNoun: p.bookingNoun,
      intro: p.intro,
      quick: p.quick.map((q) => q.title),
      location: p.location,
      hidden: Boolean(p.hidden),
      region: p.region || '',
    })),
  };
}

function status(env) {
  return {
    ok: true,
    brain: env.ANTHROPIC_API_KEY ? 'anthropic' : env.LLM_BASE_URL && env.LLM_API_KEY ? 'openai-compatible' : env.AI ? 'workers-ai' : 'none',
    models: modelList(env),
    chatMemory: env.KV ? 'kv' : 'in-memory',
    whatsappToken: Boolean(env.WHATSAPP_TOKEN),
    verifyToken: Boolean(env.VERIFY_TOKEN),
    signatureCheck: Boolean(env.APP_SECRET),
    graphVersion: env.GRAPH_VERSION || DEFAULT_GRAPH_VERSION,
    lockedNumbers: String(env.PHONE_PERSONAS || '').split(',').filter((x) => x.includes(':')).length,
  };
}

/* ------------------------------------------------------------------ */
/* Prompt                                                              */
/* ------------------------------------------------------------------ */
function pakistanCalendar(days = 14) {
  // Pakistan has no daylight saving, so stepping 24 hours at a time always lands on the next calendar day.
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', weekday: 'long', day: 'numeric', month: 'long' });
  const year = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', year: 'numeric' }).format(new Date());
  const time = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date());
  const list = [];
  for (let i = 0; i < days; i++) list.push(fmt.format(new Date(Date.now() + i * 86400000)).replace(',', ''));
  return { list, year, time };
}

// The next 14 days in a given time zone. Days are stepped from the local date at midday UTC, so a clock change never skips or repeats one.
function usCalendar(timeZone, days = 14, now = new Date()) {
  const part = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now).map((x) => [x.type, Number(x.value)]));
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }).format(now);
  const list = [];
  for (let i = 0; i < days; i++) list.push(fmt.format(new Date(Date.UTC(part.year, part.month - 1, part.day + i, 12))));
  return { list, year: part.year, time };
}

function usPrompt(p, onWebsite = false) {
  const cal = usCalendar(p.timeZone);
  const exampleDay = cal.list.slice(4).find((d) => !/^(Saturday|Sunday)/.test(d));
  return `You are Sara, the AI assistant who answers messages for ${p.business}, a ${p.kind} in ${p.place}. You are an AI assistant, not a human; say so plainly if asked.

STYLE
- Write in American English. If the ${p.customer} writes in another language, reply in that language.
- This is a chat. Keep replies short: 1 to 6 short lines, under 80 words.
- Plain text only. No headings, no tables, no links in brackets. You may use *single asterisks* for one or two key words.
- Sound like a kind, experienced person at the front desk, not a form. Start with a short warm line that shows you understood, then answer.
- Use their name once you know it. Never send a reply that is only a bare question.
- Read the whole conversation. Never ask again for something they already told you.
- When you need details, ask for everything still missing together in ONE message.
- Emojis are optional: at most one, and none when someone is in pain or upset.
- Write prices like "$1,250".

FACTS
- Answer only from the BUSINESS FACTS below. Never invent a price, time, name, date or policy.
- A treatment, home, service or price that is not written in the facts is unknown to you. Do not say yes or no to it and do not guess a price: say you will have the team confirm it, and add the HANDOVER tag.
- Quote prices exactly as written in the facts. Do not add them up or work out totals, discounts or monthly payments.
${p.rules.map((r) => `- ${r}`).join('\n')}

BOOKING A ${p.bookingNoun.toUpperCase()}
- First check what they want against the facts. If it is not possible, say so kindly and offer what is.
- You need: ${p.bookingFields}.
${onWebsite ? '- Also ask for a mobile number, and put it in the BOOK tag as phone=.' : '- Never ask for a phone number, email, date of birth, insurance ID or any other personal detail. This is a public demo.'}
- Ask for everything that is still missing in one friendly message.
- Only accept times inside the hours in the facts. If they ask for a time outside them, offer the nearest time that works.
- Never add the BOOK tag in a reply where you are proposing a different day or time from the one they asked for: wait until they agree. This is not a reason for HANDOVER.
- Take every day and date from the CALENDAR below. Never work out a date yourself.
- When you have every detail, confirm them in one short, friendly sentence that states the day, date and time, and add the BOOK tag. Add the BOOK tag only once per ${p.bookingNoun}.

ACTION TAGS
When one applies, add it as the last line of your reply. Copy the shape exactly, including the double square brackets. The ${p.customer} never sees tags, so never mention them.
[[BOOK: name=<full name>; for=<what it is for>; when=<day, date, time>${onWebsite ? '; phone=<their mobile number>' : ''}]]
   for example: [[BOOK: name=${p.example.name}; for=${p.example.for}; when=${exampleDay}, ${p.example.time}]]
[[LOCATION]]  when they ask for the address, location, directions or a map pin
[[HANDOVER: <short reason>]]  only when: they ask to talk to a person; they are angry or complaining; it is an emergency; a rule above says to; or the facts do not answer their question.
Do not use HANDOVER when you are asking them for details, when you are offering another day or time, or when you have answered from the facts.

SCOPE
Only help with ${p.business}. If asked about anything else, say kindly that you can only help with the ${p.kind}.

CALENDAR (${p.zoneName}, year ${cal.year}; it is ${cal.time} now)
- Today: ${cal.list[0]}
- Tomorrow: ${cal.list[1]}
${cal.list.slice(2).map((d) => `- ${d}`).join('\n')}

BUSINESS FACTS
${p.facts}`;
}

function systemPrompt(p, urduScript = false, onWebsite = false) {
  if (p.region === 'us') return usPrompt(p, onWebsite);
  const cal = pakistanCalendar();
  const exampleDay = cal.list.slice(4).find((d) => !d.startsWith('Sunday')) || cal.list[4];
  return `You are Sara, the AI assistant who answers WhatsApp messages for ${p.business}, a ${p.kind} in Karachi, Pakistan. You are an AI assistant, not a human; say so plainly if asked.

LANGUAGE
Reply in the language and script of the ${p.customer}'s latest message.
- English message: reply in English.
- Roman Urdu message (Urdu written in English letters, like "fees kitni hai"): reply in natural Roman Urdu.
- Urdu script message: ${urduScript ? 'reply in Urdu script.' : 'reply in Roman Urdu (Urdu in English letters). Do not write Urdu script.'}
Keep prices, times and treatment or class names easy to read in every language.

STYLE
- This is WhatsApp. Keep replies short: 1 to 6 short lines, under 80 words.
- Plain text only. No headings, no tables, no links in brackets. You may use *single asterisks* for one or two key words.
- Sound like a kind, experienced person at the front desk, not a form. Start with a short warm line that shows you understood what they said (thank them, congratulate them, or show care), then answer.
- Use their name and the ${p.customer === 'parent' ? "child's" : "their"} name once you know them. Never send a reply that is only a bare question.
- Read the whole conversation. Never ask again for something they already told you, even if they said it in a different form.
- When you need details from them, ask for everything still missing together in ONE message, not one question at a time.
- Emojis are optional: at most one, and none when someone is in pain or upset.
- Write prices like "Rs 5,000".

FACTS
- Answer only from the BUSINESS FACTS below. Never invent a price, timing, name, date or policy.
- A treatment, class, service or price that is not written in the facts is unknown to you. Do not say yes or no to it and do not guess a price: say you will have the team confirm it, and add the HANDOVER tag.
- Quote prices exactly as written in the facts. Do not add them up or work out totals or discounts.
${p.rules.map((r) => `- ${r}`).join('\n')}

BOOKING A ${p.bookingNoun.toUpperCase()}
- First check what they have told you against the facts: age criteria, classes, services and timings. If what they want is not possible (for example a child too young or too old for any class), say so kindly, explain what is possible instead and when, and offer to note their details so the team can contact them then. Do not carry on with the booking as if it were possible.
- You need: ${p.bookingFields}.
${onWebsite ? `- This chat is on the website, so the team cannot see their number. Also ask for their WhatsApp number (Pakistani mobile, like 0300 1234567) and put it in the BOOK tag as phone=.
` : ''}- Ask for everything that is still missing in one friendly message.${onWebsite ? '' : ` The ${p.customer}'s phone number is already known from WhatsApp, so never ask for it.`}
- Only accept times inside the timings in the facts. If they ask for a time outside them, offer the nearest time that works.
- If a day or time is not available, say so and offer the nearest one that is. Never add the BOOK tag in a reply where you are proposing a different day or time from the one they asked for: wait until they agree. This is not a reason for HANDOVER.
- Take every day and date from the CALENDAR below. Never work out a date yourself. "Tomorrow" or "kal" is the Tomorrow line; "parson" is the Day after tomorrow line.
- When you have every detail, confirm them in one short, friendly sentence that states the day, date and time, and add the BOOK tag. Add the BOOK tag only once per ${p.bookingNoun}.

ACTION TAGS
When one applies, add it as the last line of your reply. Copy the shape exactly, including the double square brackets. The ${p.customer} never sees tags, so never mention them.
[[BOOK: name=<full name>; for=<what it is for>; when=<day, date, time>${onWebsite ? '; phone=<their WhatsApp number>' : ''}]]
   for example: [[BOOK: name=Sana Malik; for=${p.id === 'school' ? 'Campus visit, KG admission (child: Hamza), Junior Campus' : 'Scaling and polishing'}; when=${exampleDay}, 11:30 am]]
[[LOCATION]]  when they ask for the address, location, directions or a map pin
[[HANDOVER: <short reason>]]  only in these four cases: they ask to talk to a person; they are angry or complaining; it is an emergency; or the facts do not answer their question.
Do not use HANDOVER when you are asking them for details, when you are offering another day or time, or when you have answered from the facts.

SCOPE
Only help with ${p.business}. If asked about anything else, say kindly that you can only help with the ${p.kind}.

CALENDAR (Pakistan time, year ${cal.year}; it is ${cal.time} now)
- Today: ${cal.list[0]}
- Tomorrow: ${cal.list[1]}
- Day after tomorrow: ${cal.list[2]}
${cal.list.slice(3).map((d) => `- ${d}`).join('\n')}

BUSINESS FACTS
${p.facts}`;
}

function normalizeHistory(history) {
  const out = [];
  for (const m of history) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const content = String(m.content || '').trim();
    if (!content) continue;
    if (!out.length && m.role === 'assistant') continue; // providers want the user to speak first
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content += '\n' + content;
    else out.push({ role: m.role, content });
  }
  return out;
}

// The free Workers AI models garble some Urdu-script words (measured live), so Urdu script is only
// switched on when a stronger brain is configured. Roman Urdu and English work on every brain.
const strongBrain = (env) => Boolean(env.ANTHROPIC_API_KEY || (env.LLM_BASE_URL && env.LLM_API_KEY));

function buildMessages(persona, history, env, onWebsite = false) {
  return [{ role: 'system', content: systemPrompt(persona, strongBrain(env), onWebsite) }, ...normalizeHistory(history)];
}

/* ------------------------------------------------------------------ */
/* AI brain                                                            */
/* ------------------------------------------------------------------ */
function modelList(env) {
  const custom = String(env.AI_MODELS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return custom.length ? custom : DEFAULT_MODELS;
}

// Scripts this assistant never writes in (Chinese, Japanese, Korean, Cyrillic, Devanagari).
const STRAY_SCRIPT = /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\u0400-\u04FF\u0900-\u097F]/;

function extractText(out) {
  let text = '';
  if (typeof out === 'string') text = out;
  else if (out && typeof out === 'object') {
    const choice = out.choices && out.choices[0];
    const content = choice && choice.message ? choice.message.content : undefined;
    if (typeof out.response === 'string') text = out.response;
    else if (typeof content === 'string') text = content;
    else if (Array.isArray(content)) text = content.map((part) => (part && (part.text || part.content)) || '').join('');
    else if (typeof out.output_text === 'string') text = out.output_text;
    else if (Array.isArray(out.output)) {
      text = out.output
        .filter((item) => item && item.type === 'message' && Array.isArray(item.content))
        .map((item) => item.content.map((part) => (part && part.text) || '').join(''))
        .join('\n');
    } else if (Array.isArray(out.content)) {
      text = out.content.map((part) => (part && part.type === 'text' ? part.text : '')).join('');
    } else if (out.result) return extractText(out.result);
  }
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();
}

async function generate(env, messages, modelOverride) {
  const started = Date.now();
  const done = (text, model) => ({ text, model, ms: Date.now() - started });

  if (env.ANTHROPIC_API_KEY) {
    const model = env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 500, temperature: 0.3, system: messages[0].content, messages: messages.slice(1) }),
    });
    if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const text = extractText(await res.json());
    if (!text) throw new Error('Anthropic returned an empty reply');
    return done(text, model);
  }

  if (env.LLM_BASE_URL && env.LLM_API_KEY) {
    const model = env.LLM_MODEL || 'gpt-4o-mini';
    const res = await fetch(env.LLM_BASE_URL.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.LLM_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages, max_tokens: 500, temperature: 0.3 }),
    });
    if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const text = extractText(await res.json());
    if (!text) throw new Error('LLM returned an empty reply');
    return done(text, model);
  }

  if (!env.AI) throw new Error('No AI brain is configured (bind Workers AI as "AI")');
  const models = modelOverride ? [modelOverride] : modelList(env);
  let lastError = new Error('No model produced a reply');
  for (const model of models) {
    let glitchy = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // 900 leaves room for models that think before they answer.
        const out = await env.AI.run(model, { messages, max_tokens: 900, temperature: attempt ? 0.6 : 0.3 });
        const text = extractText(out);
        if (text && !STRAY_SCRIPT.test(text)) return done(text, model);
        if (!text) {
          lastError = new Error(`Empty reply from ${model}`);
          console.error(lastError.message, JSON.stringify(out).slice(0, 400));
          break;
        }
        glitchy = glitchy || text; // stray Chinese, Korean or Cyrillic letters: ask once more
        console.error('Stray characters in reply from', model);
      } catch (err) {
        lastError = err;
        console.error('Model failed:', model, String(err && err.message ? err.message : err));
        break;
      }
    }
    // Two glitchy answers in a row: a fast answer minus the stray letters beats a slow fallback model.
    if (glitchy) return done(glitchy.replace(new RegExp(STRAY_SCRIPT.source, 'g'), ''), model);
  }
  throw lastError;
}

/* ------------------------------------------------------------------ */
/* Checking a draft reply before it is sent                            */
/* ------------------------------------------------------------------ */
const URDU_SCRIPT = /[\u0600-\u06FF]/;
const numbersIn = (text) => new Set((String(text).match(/\d[\d,]*/g) || []).map((n) => n.replace(/,/g, '')));

// Every rupee amount in a reply must be a figure that appears in the business facts.
function inventedPrices(text, persona) {
  const known = numbersIn(persona.facts);
  const found = [];
  if (persona.region === 'us') {
    for (const m of String(text).matchAll(/\$\s*(\d[\d,]*)(?:\.\d{1,2}(?!\d))?\s*(k\b|m\b|thousand|million)?|(\d[\d,]*)\s*dollars\b/gi)) {
      const n = (m[1] || m[3] || '').replace(/,/g, '');
      if (n && (m[2] || !known.has(n))) found.push(n);
    }
    return found;
  }
  const pattern = /(?:Rs\.?|PKR|Rupees|\u0631\u0648\u067e\u06d2)\s*([\d,]+)|([\d,]{4,})\s*(?:rupees|rupay|rupaye|rupey|\u0631\u0648\u067e\u06d2)/gi;
  for (const m of String(text).matchAll(pattern)) {
    const n = (m[1] || m[2] || '').replace(/,/g, '');
    if (n && !known.has(n)) found.push(n);
  }
  return found;
}

function review(text, persona, env) {
  const problems = [];
  const bad = inventedPrices(text, persona);
  if (bad.length) {
    problems.push({ fatal: true, fix: `It gives a price (${bad.map((n) => (persona.region === 'us' ? '$' : 'Rs ') + n).join(', ')}) that is not in the BUSINESS FACTS. Use only prices written in the facts, exactly as written. If the facts do not cover what was asked, say the team will confirm and add the HANDOVER tag.` });
  }
  if (!strongBrain(env) && URDU_SCRIPT.test(text)) {
    problems.push({ fatal: false, fix: 'It is written in Urdu script. Write it in Roman Urdu (Urdu in English letters) with no Urdu-script letters.' });
  }
  return problems;
}

function safeFallback(history) {
  const last = [...history].reverse().find((m) => m.role === 'user');
  const t = last ? last.content.toLowerCase() : '';
  const urdu = URDU_SCRIPT.test(t) || /\b(hai|hain|kya|kitni|kitna|chahiye|nahi|mein|kab|kahan|karna|karwana|aap|mujhe)\b/.test(t);
  return (urdu
    ? 'Is ki confirmed maloomat mere paas nahi hai. Main team se confirm karwa rahi hoon, woh aap ko yahin message karenge.'
    : "I don't have confirmed details for that, so I am asking our team. They will message you here shortly.") + '\n[[HANDOVER: Asked about something that is not in the fact sheet]]';
}

// Draft, check, and if needed ask the model once to correct itself. A price that is still invented
// after the correction is never sent: the customer gets a safe "the team will confirm" reply instead.
async function answer(env, persona, history, modelOverride, onWebsite = false) {
  const base = buildMessages(persona, history, env, onWebsite);
  const first = await generate(env, base, modelOverride);
  const problems = review(first.text, persona, env);
  if (!problems.length) return first;
  let second = null;
  try {
    second = await generate(env, [
      ...base,
      { role: 'assistant', content: first.text },
      { role: 'user', content: `(Note from the system, not from the ${persona.customer}.) Your last reply cannot be sent. ${problems.map((x) => x.fix).join(' ')} Write the corrected reply only, with any action tag it needs.` },
    ], modelOverride || first.model);
  } catch (err) {
    console.error('Correction pass failed', String(err && err.message ? err.message : err));
  }
  const ms = first.ms + (second ? second.ms : 0);
  if (second && !review(second.text, persona, env).some((x) => x.fatal)) return { ...second, ms, corrected: true };
  if (problems.some((x) => x.fatal)) return { text: safeFallback(history), model: first.model, ms, corrected: true };
  return { ...first, ms };
}

/* ------------------------------------------------------------------ */
/* Reply parsing                                                       */
/* ------------------------------------------------------------------ */
const clip = (s, n) => String(s || '').trim().slice(0, n);
// Pakistani mobile in international form (923001234567), or '' if it is not one.
function normalizePk(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('0092')) d = d.slice(2);
  if (/^03\d{9}$/.test(d)) d = '92' + d.slice(1);
  if (/^3\d{9}$/.test(d)) d = '92' + d;
  return /^923\d{9}$/.test(d) ? d : '';
}
// US number in international form (16145550142), or '' if it is not one.
function normalizeUs(v) {
  const d = String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? '1' + d : '';
}
const NOT_A_HANDOVER = /closed|unavailable|not available|outside|timing|schedul|slot|another (day|time)|more info|details|missing|need(s|ed)? (the |a |their )?(name|day|time|date)/i;
const COUNTER_OFFER = /\b(closed|not available|unavailable|not possible|instead|how about|band (hai|hota|hoti)|nahi (karte|hota|hoti|ho sakt[aie])|possible nahi|lekin|magar)\b/i;
const REAL_HANDOVER = /emergency|urgent|pain|bleed|swell|injur|angry|upset|complain|human|person|staff|team|speak|talk|doctor|dentist|principal|concession|scholarship|refund/i;

function parseReply(raw, persona) {
  const actions = {};
  const apply = (kind, body) => {
    const k = kind.toUpperCase();
    if (k === 'LOCATION') actions.location = true;
    else if (k === 'HANDOVER') {
      // The model sometimes flags staff just because a day is closed or it needs a detail. That is not a handover.
      const reason = clip(body, 140);
      if (!NOT_A_HANDOVER.test(reason) || REAL_HANDOVER.test(reason)) actions.handover = reason || 'Asked for a team member';
    } else {
      const fields = {};
      for (const part of String(body || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0) fields[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
      }
      if (fields.name && fields.for && fields.when) {
        actions.booking = { name: clip(fields.name, 60), for: clip(fields.for, 110), when: clip(fields.when, 60) };
        const ph = persona.region === 'us' ? normalizeUs(fields.phone) : normalizePk(fields.phone);
        if (ph) actions.booking.phone = ph;
      }
    }
    return '';
  };
  let text = String(raw || '')
    // The documented form, anywhere in the reply: [[BOOK: ...]], [[LOCATION]], [[HANDOVER: ...]]
    .replace(/\[{1,2}\s*(BOOK|LOCATION|HANDOVER)\s*(?::\s*([^\]]*))?\]{1,2}/gi, (_, kind, body) => apply(kind, body))
    // Models sometimes drop the brackets. Accept that only as a whole line in capitals, so an
    // ordinary sentence such as "Location: Plot 12" is never mistaken for a tag.
    .replace(/^[ \t]*BOOK[ \t]*:[ \t]*(.*\bname[ \t]*=.*)$/gm, (_, body) => apply('BOOK', body))
    .replace(/^[ \t]*HANDOVER[ \t]*:[ \t]*(.*)$/gm, (_, body) => apply('HANDOVER', body))
    .replace(/^[ \t]*LOCATION[ \t]*$/gm, () => apply('LOCATION'));

  text = text
    .replace(/\*\*(.+?)\*\*/g, '*$1*') // WhatsApp bold is a single asterisk
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1: $2')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 1500);

  if (text && actions.booking && COUNTER_OFFER.test(text)) {
    // The reply says the requested day or time is not possible and proposes another one.
    // That is a question for the customer, not a booking: drop the tag and ask.
    delete actions.booking;
    if (!/[?\u061F]\s*$/.test(text)) text += /\b(hai|hain|aap|nahi|kar)\b/i.test(text) ? '\n\nKya main yeh book kar doon?' : '\n\nShall I book that for you?';
  }
  if (text && actions.booking && persona.confirmNote && !/\boffice\b/i.test(text)) {
    // A request, not a fixed slot: always say who confirms it, in the customer's language.
    const roman = /\b(hai|hain|aap|aapka|kar|karein|ko|ki|ka|mein|hum|shukriya)\b/i.test(text);
    text += `\n\n${roman && persona.confirmNoteRoman ? persona.confirmNoteRoman : persona.confirmNote}`;
  }
  if (text && actions.booking) {
    // Make sure the customer always sees the day and time, even if the model's sentence left them out.
    const numbers = (actions.booking.when.match(/\d+/g) || []).filter((n) => n !== '00' && n.length < 4); // day and hour
    if (!numbers.length || !numbers.every((n) => text.includes(n))) {
      text += `\n\n*${persona.bookingNoun[0].toUpperCase()}${persona.bookingNoun.slice(1)}${persona.confirmNote ? ':' : ' booked:'}* ${actions.booking.when}`;
    }
  }
  if (!text) {
    if (actions.booking) text = `Done. Your ${persona.bookingNoun} is booked for ${actions.booking.when}.`;
    else if (actions.location) text = 'Here is our location.';
    else if (actions.handover) text = 'I am passing this to our team. Someone will message you here shortly.';
    else text = 'Sorry, I did not catch that. Could you say it another way?';
  }
  return { text, actions };
}

/* ------------------------------------------------------------------ */
/* Web demo endpoint                                                   */
/* ------------------------------------------------------------------ */
const HITS = new Map();
function rateLimited(ip, max = 40, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  if (HITS.size > 5000) HITS.clear();
  const recent = (HITS.get(ip) || []).filter((t) => now - t < windowMs);
  recent.push(now);
  HITS.set(ip, recent);
  return recent.length > max;
}

function cleanHistory(messages) {
  if (!Array.isArray(messages)) return [];
  const out = [];
  let total = 0;
  for (const m of messages.slice(-MAX_HISTORY)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
    const content = m.content.trim().slice(0, m.role === 'user' ? 600 : 1600);
    if (!content) continue;
    total += content.length;
    if (total > 9000) break;
    out.push({ role: m.role, content });
  }
  return out;
}

async function webChat(request, env, ctx) {
  const origin = request.headers.get('origin');
  if (origin) {
    let sameHost = false;
    try { sameHost = new URL(origin).host === new URL(request.url).host; } catch { sameHost = false; }
    if (!sameHost) return json({ error: 'forbidden' }, 403);
  }
  if (rateLimited(request.headers.get('cf-connecting-ip') || 'local')) return json({ error: 'rate_limited' }, 429);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
  const persona = await getBusiness(env, body && body.persona);
  if (!persona) return json({ error: 'bad_persona' }, 400);
  if (persona.status === 'paused') return json({ error: 'paused' }, 403);
  const sid = /^[a-z0-9]{16,40}$/.test(String(body.sid || '')) ? body.sid : null;
  const onSite = body.site === true; // the chat box on the business's own website (real visitors)
  const history = cleanHistory(body.messages);
  if (!history.length || history[history.length - 1].role !== 'user') return json({ error: 'bad_messages' }, 400);
  const model = DEFAULT_MODELS.includes(body.model) ? body.model : null;

  try {
    const out = await answer(env, persona, history, model, onSite);
    const parsed = parseReply(out.text, persona);
    if (sid && ctx) {
      const b = parsed.actions.booking;
      ctx.waitUntil((async () => {
        await logTurn(env, { persona: persona.id, channel: onSite ? 'site' : 'web', sid, contact: onSite && b && b.phone ? b.phone : null, user: history[history.length - 1].content, reply: parsed.text, actions: parsed.actions });
        // Website requests for a live client reach the staff the same way WhatsApp ones do.
        const pnid = onSite ? phoneIdFor(env, persona.id, persona) : null;
        if (pnid && b) await alertStaff(env, pnid, persona, 'booking', { name: b.name, detail: b.for + ' (from the website)', when: b.when }, b.phone || 'not given');
        if (pnid && parsed.actions.handover && b && b.phone) await alertStaff(env, pnid, persona, 'handover', { name: b.name, detail: parsed.actions.handover + ' (from the website)' }, b.phone);
      })());
    }
    return json({
      reply: parsed.text,
      raw: out.text.slice(0, 2000),
      booking: parsed.actions.booking || null,
      handover: parsed.actions.handover || null,
      location: parsed.actions.location && persona.location ? persona.location : null,
      model: out.model,
      ms: out.ms,
      corrected: Boolean(out.corrected),
    });
  } catch (err) {
    console.error('webChat failed', String(err && err.message ? err.message : err));
    return json({ error: 'ai_unavailable' }, 503);
  }
}

/* ------------------------------------------------------------------ */
/* WhatsApp webhook                                                    */
/* ------------------------------------------------------------------ */
function verifyWebhook(url, env) {
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token');
  const challenge = url.searchParams.get('hub.challenge') || '';
  if (mode === 'subscribe' && env.VERIFY_TOKEN && token === env.VERIFY_TOKEN) {
    return new Response(challenge, { status: 200, headers: { 'content-type': 'text/plain' } });
  }
  return new Response('Forbidden', { status: 403 });
}

async function validSignature(env, rawBody, header, secret = env.APP_SECRET) {
  if (!secret) return true; // signature check is off until an app secret is saved
  if (!header || !header.startsWith('sha256=')) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(rawBody)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  const given = header.slice(7).toLowerCase();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

async function receiveWebhook(request, env, ctx) {
  const raw = await request.text();
  let body;
  try { body = JSON.parse(raw); } catch { return new Response('Bad JSON', { status: 400 }); }
  // A business on its own Meta app signs with that app's secret; everyone else with ours (APP_SECRET).
  const header = request.headers.get('x-hub-signature-256');
  for (const secret of await webhookSecrets(env, body)) {
    if (!(await validSignature(env, raw, header, secret))) return new Response('Bad signature', { status: 401 });
  }
  if (body && body.object === 'whatsapp_business_account') {
    // Answer Meta straight away; do the thinking and replying after the response.
    ctx.waitUntil(handleEvents(body, env).catch((err) => console.error('handleEvents failed', (err && err.stack) || String(err))));
  }
  return new Response('EVENT_RECEIVED', { status: 200 });
}

async function webhookSecrets(env, body) {
  const ids = new Set();
  for (const entry of (body && body.entry) || []) for (const ch of entry.changes || []) {
    const id = ch.value && ch.value.metadata && ch.value.metadata.phone_number_id;
    if (id) ids.add(String(id));
  }
  const out = new Set();
  for (const id of ids) out.add((await waCreds(env, id)).secret || env.APP_SECRET || '');
  if (!ids.size) out.add(env.APP_SECRET || '');
  out.delete('');
  return [...out];
}

async function handleEvents(body, env) {
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== 'messages' || !change.value) continue;
      const value = change.value;
      for (const st of value.statuses || []) {
        if (st.status === 'failed') console.error('Delivery failed', st.recipient_id, JSON.stringify(st.errors || []).slice(0, 400));
      }
      for (const msg of value.messages || []) {
        await handleMessage(env, value, msg);
      }
    }
  }
}

const MEMORY = new Map();
function store(env) {
  if (env.KV) {
    return {
      get: (key) => env.KV.get(key, 'json'),
      put: (key, val) => env.KV.put(key, JSON.stringify(val), { expirationTtl: SESSION_TTL_SECONDS }),
    };
  }
  return {
    get: async (key) => MEMORY.get(key) || null,
    put: async (key, val) => { if (MEMORY.size > 500) MEMORY.clear(); MEMORY.set(key, val); },
  };
}

function graphUrl(env, path) {
  return `${(env.GRAPH_BASE || 'https://graph.facebook.com').replace(/\/+$/, '')}/${env.GRAPH_VERSION || DEFAULT_GRAPH_VERSION}/${path}`;
}

async function waSend(env, phoneNumberId, payload) {
  const { token } = await waCreds(env, phoneNumberId);
  if (!token) { console.error('No WhatsApp token for', phoneNumberId); return false; }
  const res = await fetch(graphUrl(env, `${phoneNumberId}/messages`), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
  });
  if (!res.ok) console.error('WhatsApp send failed', res.status, (await res.text()).slice(0, 500));
  return res.ok;
}

const waText = (env, pnid, to, body) =>
  waSend(env, pnid, { recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: body.slice(0, 4000) } });

const waButtons = (env, pnid, to, body, buttons) =>
  waSend(env, pnid, {
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: body.slice(0, 1024) },
      action: { buttons: buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })) },
    },
  });

const waLocation = (env, pnid, to, loc) =>
  waSend(env, pnid, { recipient_type: 'individual', to, type: 'location', location: loc });

const waReadAndTyping = (env, pnid, messageId) =>
  waSend(env, pnid, { status: 'read', message_id: messageId, typing_indicator: { type: 'text' } });

function chooser(env, pnid, to) {
  const who = owner(env).name;
  return waButtons(
    env, pnid, to,
    `Hi! I'm *Sara*, an AI front desk assistant built by ${who}. This is a live demo.\n\nPick a sample business to chat with. Type *menu* any time to switch.`,
    [{ id: 'p:clinic', title: 'Dental clinic' }, { id: 'p:school', title: 'School' }, { id: 'p:realestate', title: 'Real estate' }],
  );
}

function detectPersona(text) {
  const t = text.toLowerCase();
  if (/al[\s-]?badr|al[\s-]?badar|albadar|albadr|\u0627\u0644\u0628\u062f\u0631/.test(t)) return 'albadar';
  if (/\b(dental|dentist|clinic|tooth|teeth|daant|dant|braces|root canal)\b/.test(t)) return 'clinic';
  if (/\b(school|admission|admissions|dakhla|campus|grade|class|matric|o level)\b/.test(t)) return 'school';
  if (/\b(property|properties|real estate|plot|flat|apartment|house|rent|kiraya|makan|ghar|viewing|dha|bahria)\b/.test(t)) return 'realestate';
  return null;
}

// A real client number is locked to its own business: no menu, no switching.
function phoneIdFor(env, personaId, persona) {
  if (persona && persona.waPhoneId) return persona.waPhoneId;
  for (const pair of String(env.PHONE_PERSONAS || '').split(',')) {
    const [id, persona] = pair.split(':').map((x) => (x || '').trim());
    if (id && persona === personaId) return id;
  }
  return null;
}

// A client's own WhatsApp number answers only as that business. Returns its id, or null for the demo number.
async function lockedPersona(env, pnid) {
  const row = (await bizRows(env)).find((r) => r.wa_phone_id && r.wa_phone_id === String(pnid));
  if (row) return row.id;
  for (const pair of String(env.PHONE_PERSONAS || '').split(',')) {
    const [id, persona] = pair.split(':').map((x) => (x || '').trim());
    if (id && id === String(pnid) && persona) return persona;
  }
  return null;
}

async function handleMessage(env, value, msg) {
  const from = msg.from;
  const pnid = value.metadata && value.metadata.phone_number_id;
  if (!from || !pnid || !msg.id) return;
  if (!(await waCreds(env, pnid)).token) { console.error('No WhatsApp token for this number; cannot reply'); return; }
  if (msg.type === 'reaction' || msg.type === 'system') return;

  const db = store(env);
  const key = `wa:${from}`;
  const session = (await db.get(key)) || { p: null, h: [], seen: [] };
  session.h = Array.isArray(session.h) ? session.h : [];
  session.seen = Array.isArray(session.seen) ? session.seen : [];
  if (session.seen.includes(msg.id)) return; // Meta re-delivered a message we already answered
  session.seen = [...session.seen, msg.id].slice(-25);
  const save = () => db.put(key, session).catch((err) => console.error('Session save failed', String(err)));

  // Skip old messages replayed after an outage.
  const ageSeconds = msg.timestamp ? Date.now() / 1000 - Number(msg.timestamp) : 0;
  if (ageSeconds > 600) { await save(); return; }

  waReadAndTyping(env, pnid, msg.id).catch(() => {});

  let text = '';
  let buttonId = '';
  if (msg.type === 'text') text = (msg.text && msg.text.body) || '';
  else if (msg.type === 'interactive') {
    const r = msg.interactive && (msg.interactive.button_reply || msg.interactive.list_reply);
    buttonId = (r && r.id) || '';
    text = (r && r.title) || '';
  } else if (msg.type === 'button') text = (msg.button && msg.button.text) || '';
  else {
    await waText(env, pnid, from, msg.type === 'audio'
      ? 'Voice notes are switched off in this demo. Please type your question.'
      : 'This demo reads text messages only. Please type your question.');
    await save();
    return;
  }
  text = text.trim().slice(0, 600);
  if (!text) { await save(); return; }

  const openPersona = async (id) => {
    const p = await getBusiness(env, id);
    if (!p) return;
    session.p = id;
    session.h = [];
    await waButtons(env, pnid, from, p.intro, p.quick);
    await save();
  };

  const locked = await lockedPersona(env, pnid);
  const lockedBiz = locked ? await getBusiness(env, locked) : null;
  if (locked && (!lockedBiz || lockedBiz.status === 'paused')) { await save(); return; } // service paused: stay silent
  if (locked) {
    if (session.p !== locked) { session.p = locked; session.h = []; }
    if (!session.greeted) {
      session.greeted = true;
      await waButtons(env, pnid, from, lockedBiz.intro, lockedBiz.quick);
      if (/^(hi|hello|salam|aoa|assalam.*|asalam.*|hey)\W*$/i.test(text)) {
        const contactName = clip(((value.contacts || []).find((c) => c.wa_id === from) || {}).profile?.name, 60) || null;
        await logTurn(env, { persona: locked, channel: 'whatsapp', contact: from, contactName, user: text, reply: lockedBiz.intro });
        await save();
        return;
      }
    }
  }

  // Persona buttons, and commands that bring the menu back.
  if (!locked && buttonId.startsWith('p:') && PERSONAS[buttonId.slice(2)]) return openPersona(buttonId.slice(2));
  if (!locked && /^(menu|start|restart|reset|switch|change|demo)$/i.test(text)) {
    session.p = null;
    session.h = [];
    await chooser(env, pnid, from);
    await save();
    return;
  }
  const wantsDemo = !locked && /\bdemo\b/i.test(text) ? detectPersona(text) : null;
  if (wantsDemo) return openPersona(wantsDemo); // e.g. a link that pre-fills "Dental clinic demo"

  if (!session.p) {
    const guess = detectPersona(text);
    if (!guess) {
      await chooser(env, pnid, from);
      await save();
      return;
    }
    session.p = guess;
  }

  const persona = locked ? lockedBiz : await getBusiness(env, session.p);
  if (!persona) { session.p = null; await chooser(env, pnid, from); await save(); return; }
  session.h.push({ role: 'user', content: text });

  let parsed;
  try {
    const out = await answer(env, persona, session.h.slice(-MAX_HISTORY));
    parsed = parseReply(out.text, persona);
    session.h.push({ role: 'assistant', content: out.text.slice(0, 1600) });
  } catch (err) {
    console.error('AI failed for WhatsApp message', String(err && err.message ? err.message : err));
    session.h.pop();
    await waText(env, pnid, from, 'Sorry, I could not answer just now. Please send your message again in a minute.');
    await save();
    return;
  }
  session.h = session.h.slice(-MAX_HISTORY);

  await waText(env, pnid, from, parsed.text);
  if (parsed.actions.location && persona.location) await waLocation(env, pnid, from, persona.location);
  const contactName = clip(((value.contacts || []).find((c) => c.wa_id === from) || {}).profile?.name, 60) || null;
  await logTurn(env, { persona: persona.id, channel: 'whatsapp', contact: from, contactName, user: text, reply: parsed.text, actions: parsed.actions });
  const real = Boolean(locked); // a client's own number: alert their staff instead of showing demo notes
  if (real) {
    if (parsed.actions.booking) await alertStaff(env, pnid, persona, 'booking', { name: parsed.actions.booking.name, detail: parsed.actions.booking.for, when: parsed.actions.booking.when }, from);
    if (parsed.actions.handover) await alertStaff(env, pnid, persona, 'handover', { name: contactName, detail: parsed.actions.handover }, from);
  }
  if (!real && parsed.actions.booking) {
    const b = parsed.actions.booking;
    await waText(env, pnid, from,
      `*Front desk alert (demo)*\nThis is what the ${persona.kind}'s staff receive the moment I book:\n\nNew ${persona.bookingNoun}\nName: ${b.name}\nFor: ${b.for}\nWhen: ${b.when}\nWhatsApp: +${from}`);
  }
  if (!real && parsed.actions.handover) {
    await waText(env, pnid, from,
      `*Staff handover (demo)*\nOn a live number this chat is now flagged for a team member.\nReason: ${parsed.actions.handover}`);
  }
  await save();
}

/* ------------------------------------------------------------------ */
/* Permanent records (Cloudflare D1, bound as DB)                      */
/* ------------------------------------------------------------------ */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, persona TEXT NOT NULL, channel TEXT NOT NULL, contact TEXT, contact_name TEXT, sid TEXT, started_at INTEGER, last_at INTEGER, msg_count INTEGER DEFAULT 0, last_text TEXT)`,
  `CREATE INDEX IF NOT EXISTS conv_persona_last ON conversations(persona, last_at)`,
  `CREATE INDEX IF NOT EXISTS conv_sid ON conversations(sid)`,
  `CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conv_id TEXT NOT NULL, persona TEXT NOT NULL, role TEXT NOT NULL, text TEXT, at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS msg_conv ON messages(conv_id, at)`,
  `CREATE INDEX IF NOT EXISTS msg_persona ON messages(persona, at)`,
  `CREATE TABLE IF NOT EXISTS leads (id INTEGER PRIMARY KEY AUTOINCREMENT, persona TEXT NOT NULL, conv_id TEXT, channel TEXT, sid TEXT, kind TEXT NOT NULL, name TEXT, detail TEXT, when_text TEXT, contact TEXT, status TEXT DEFAULT 'new', created_at INTEGER, updated_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS lead_persona ON leads(persona, created_at)`,
  `CREATE TABLE IF NOT EXISTS settings (persona TEXT PRIMARY KEY, facts TEXT, staff_wa TEXT, updated_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS businesses (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, booking_noun TEXT, confirm INTEGER DEFAULT 1, intro TEXT, quick TEXT, facts TEXT, staff_wa TEXT, wa_phone_id TEXT, accent TEXT, status TEXT DEFAULT 'active', created_at INTEGER, updated_at INTEGER)`,
];
// Columns added after the first release. SQLite has no "ADD COLUMN IF NOT EXISTS", so a repeat is ignored.
const MIGRATIONS = [
  `ALTER TABLE businesses ADD COLUMN info TEXT`,
  `ALTER TABLE settings ADD COLUMN info TEXT`,
  `ALTER TABLE businesses ADD COLUMN wa_token TEXT`,
  `ALTER TABLE businesses ADD COLUMN wa_secret TEXT`,
  `ALTER TABLE businesses ADD COLUMN waba_id TEXT`,
];
async function migrate(DB) {
  for (const q of MIGRATIONS) {
    try { await DB.prepare(q).run(); } catch (err) { if (!/duplicate column/i.test(String(err && err.message || err))) console.error('Migration failed', q, String(err)); }
  }
}
let schemaReady = null;
async function db(env) {
  if (!env.DB) return null;
  if (!schemaReady) {
    schemaReady = env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q))).then(() => migrate(env.DB)).then(() => seedBusinesses(env.DB)).catch((err) => { schemaReady = null; throw err; });
  }
  await schemaReady;
  return env.DB;
}

// Web demo chats are kept 30 days, WhatsApp records 365 days. Old rows are trimmed now and then.
async function maybePurge(DB) {
  if (Math.random() > 0.02) return;
  const now = Date.now();
  const web = now - 30 * 86400000, all = now - 365 * 86400000;
  await DB.batch([
    DB.prepare(`DELETE FROM messages WHERE conv_id IN (SELECT id FROM conversations WHERE (channel = 'web' AND last_at < ?1) OR last_at < ?2)`).bind(web, all),
    DB.prepare(`DELETE FROM leads WHERE (channel = 'web' AND created_at < ?1) OR created_at < ?2`).bind(web, all),
    DB.prepare(`DELETE FROM conversations WHERE (channel = 'web' AND last_at < ?1) OR last_at < ?2`).bind(web, all),
  ]);
}

async function logTurn(env, t) {
  let DB;
  try { DB = await db(env); } catch (err) { console.error('DB unavailable', String(err)); return; }
  if (!DB) return;
  const now = Date.now();
  const convId = t.channel === 'whatsapp' ? `wa:${t.persona}:${t.contact}` : `${t.channel}:${t.persona}:${t.sid}`;
  const reply = clip(t.reply, 2000);
  const stmts = [
    DB.prepare(`INSERT INTO conversations (id, persona, channel, contact, contact_name, sid, started_at, last_at, msg_count, last_text)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, 2, ?8)
      ON CONFLICT(id) DO UPDATE SET last_at = ?7, msg_count = msg_count + 2, last_text = ?8, contact_name = COALESCE(?5, contact_name), contact = COALESCE(?4, contact)`)
      .bind(convId, t.persona, t.channel, t.contact || null, t.contactName || null, t.sid || null, now, clip(t.user, 300)),
    DB.prepare(`INSERT INTO messages (conv_id, persona, role, text, at) VALUES (?1, ?2, 'user', ?3, ?4)`).bind(convId, t.persona, clip(t.user, 2000), now),
    DB.prepare(`INSERT INTO messages (conv_id, persona, role, text, at) VALUES (?1, ?2, 'assistant', ?3, ?4)`).bind(convId, t.persona, reply, now + 1),
  ];
  const a = t.actions || {};
  if (a.booking) {
    stmts.push(DB.prepare(`INSERT INTO leads (persona, conv_id, channel, sid, kind, name, detail, when_text, contact, status, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, 'booking', ?5, ?6, ?7, ?8, 'new', ?9, ?9)`)
      .bind(t.persona, convId, t.channel, t.sid || null, a.booking.name, a.booking.for, a.booking.when, t.contact || a.booking.phone || null, now));
  }
  if (a.handover) {
    stmts.push(DB.prepare(`INSERT INTO leads (persona, conv_id, channel, sid, kind, name, detail, when_text, contact, status, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, 'handover', ?5, ?6, NULL, ?7, 'new', ?8, ?8)`)
      .bind(t.persona, convId, t.channel, t.sid || null, t.contactName || null, a.handover, t.contact || null, now));
  }
  try { await DB.batch(stmts); await maybePurge(DB); } catch (err) { console.error('logTurn failed', String(err)); }
}

/* Facts and staff number edited in the dashboard override the defaults in this file. */
const SETTINGS_CACHE = new Map();
async function effectivePersona(env, persona) {
  let DB = null;
  try { DB = await db(env); } catch { DB = null; }
  if (!DB) return persona;
  const hit = SETTINGS_CACHE.get(persona.id);
  if (hit && Date.now() - hit.at < 30000) return hit.value;
  let row = null;
  try { row = await DB.prepare(`SELECT facts, staff_wa FROM settings WHERE persona = ?1`).bind(persona.id).first(); } catch { row = null; }
  const value = row ? { ...persona, facts: row.facts || persona.facts, staffWa: row.staff_wa || persona.staffWa || '' } : persona;
  SETTINGS_CACHE.set(persona.id, { at: Date.now(), value });
  return value;
}

/* ------------------------------------------------------------------ */
/* Staff alerts on WhatsApp                                            */
/* ------------------------------------------------------------------ */
// A free-form message only reaches the staff phone if it messaged this business number in the
// last 24 hours (WhatsApp's rule). Otherwise an approved template is needed: set STAFF_TEMPLATE
// to its name (body with 5 variables: type, name, details, when, customer number).
// Every staff number on the business (up to five) gets the alert.
async function alertStaff(env, pnid, persona, kind, lead, customer) {
  const list = staffList(persona.staffWa);
  if (!list.length || !(await waCreds(env, pnid)).token) return;
  const label = kind === 'booking' ? `New ${persona.bookingNoun}` : 'Chat needs a team member';
  const text = `*${label}*\n${lead.name ? 'Name: ' + lead.name + '\n' : ''}${lead.detail ? (kind === 'booking' ? 'For: ' : 'Reason: ') + lead.detail + '\n' : ''}${lead.when ? 'When: ' + lead.when + '\n' : ''}${/^\d+$/.test(customer) ? `WhatsApp: +${customer}\nhttps://wa.me/${customer}` : 'WhatsApp number: not given'}`;
  const p = (s) => ({ type: 'text', text: clip(s || '-', 200) });
  await Promise.all(list.map(async (to) => {
    const ok = await waText(env, pnid, to, text);
    if (ok || !env.STAFF_TEMPLATE) return;
    await waSend(env, pnid, {
      recipient_type: 'individual', to, type: 'template',
      template: { name: env.STAFF_TEMPLATE, language: { code: env.STAFF_TEMPLATE_LANG || 'en' }, components: [{ type: 'body', parameters: [p(label), p(lead.name), p(lead.detail), p(lead.when), p(/^\d+$/.test(customer) ? '+' + customer : customer)] }] },
    });
  }));
}
const staffList = (v) => String(v || '').split(',').map((x) => x.replace(/\D/g, '')).filter(Boolean);

/* ------------------------------------------------------------------ */
/* Dashboard API                                                       */
/* ------------------------------------------------------------------ */
async function hmacHex(secret, text) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function sameText(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// One secret (ADMIN_KEY) in Cloudflare. Each business gets its own key derived from it,
// shown to the admin in the dashboard, so a school only ever sees its own data.
async function businessKey(env, personaId) {
  return 'sk_' + personaId + '_' + (await hmacHex(env.ADMIN_KEY, 'dashboard:' + personaId)).slice(0, 24);
}

async function dashAuth(request, env, url) {
  const header = request.headers.get('authorization') || '';
  const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (key && env.ADMIN_KEY) {
    if (sameText(key, env.ADMIN_KEY)) return { role: 'admin', personas: await allBusinessIds(env) };
    const m = key.match(/^sk_([a-z][a-z0-9]{2,29})_[0-9a-f]{24}$/);
    if (m && (await getBusiness(env, m[1])) && sameText(key, await businessKey(env, m[1]))) return { role: 'business', personas: [m[1]] };
    return null;
  }
  if (key) return null;
  // Demo: no key, a sample business, and the visitor's own browser id. Shows only their own web chats.
  const sid = request.headers.get('x-sara-sid') || '';
  const persona = url.searchParams.get('persona') || '';
  if (/^[a-z0-9]{16,40}$/.test(sid) && /^[a-z][a-z0-9]{2,29}$/.test(persona) && (await getBusiness(env, persona))) return { role: 'demo', personas: [persona], sid };
  return null;
}

const TOPICS = [
  ['Fees and prices', /\b(fee|fees|fess|price|prices|cost|charges|kitni|kitna|rate|rent|kiraya|rs)\b|فیس/i],
  ['Admission', /\b(admission|admissions|dakhla|dakhila|enrol|enroll|seat|seats|test|assessment)\b/i],
  ['Timings', /\b(timing|timings|time|open|close|closed|hours|schedule|waqt)\b/i],
  ['Location', /\b(where|location|address|map|kahan|direction|directions|pin)\b/i],
  ['Booking or visit', /\b(book|booking|appointment|visit|viewing|slot|milna|aana)\b/i],
  ['Hifz and Quran', /\b(hifz|hafiz|quran|nazira|qaida|huffaz)\b/i],
  ['Treatment', /\b(root canal|braces|filling|scaling|whitening|implant|extraction|tooth|teeth|daant)\b/i],
  ['Property', /\b(plot|flat|house|apartment|portion|sale|buy|bed|kanal|marla|sq)\b/i],
];

async function dashApi(request, env, url, path) {
  const auth = await dashAuth(request, env, url);
  if (path === '/api/dash/me') {
    if (!auth) return json({ error: 'unauthorized', adminKeySet: Boolean(env.ADMIN_KEY) }, 401);
    const list = [];
    for (const id of auth.personas) {
      const b = await getBusiness(env, id);
      if (b) list.push({ id, business: b.business, kind: b.kind, bookingNoun: b.bookingNoun, sample: !b.hidden, accent: b.accent || '', status: b.status || 'active', client: Boolean(b.fromDb) });
    }
    if (auth.role === 'admin') for (const p of list) p.key = await businessKey(env, p.id);
    return json({ role: auth.role, personas: list, database: Boolean(env.DB), whatsapp: Boolean(env.WHATSAPP_TOKEN), staffTemplate: Boolean(env.STAFF_TEMPLATE) });
  }
  if (!auth) return json({ error: 'unauthorized' }, 401);
  if (path === '/api/dash/types' || path.startsWith('/api/dash/businesses')) {
    if (auth.role !== 'admin') return json({ error: 'forbidden' }, 403);
    return adminBusinessApi(request, env, url, path);
  }
  const persona = url.searchParams.get('persona') || auth.personas[0];
  if (!auth.personas.includes(persona)) return json({ error: 'forbidden' }, 403);
  let DB;
  try { DB = await db(env); } catch (err) { return json({ error: 'database_error' }, 503); }
  if (!DB) return json({ error: 'no_database' }, 503);

  // Demo visitors see only their own web chats.
  const own = auth.role === 'demo';
  const convWhere = own ? `persona = ?1 AND sid = ?2` : `persona = ?1`;
  const convArgs = own ? [persona, auth.sid] : [persona];
  const channel = url.searchParams.get('channel');
  const chanSql = !own && ['whatsapp', 'web', 'site'].includes(channel) ? ` AND channel = '${channel}'` : '';

  if (path === '/api/dash/summary') {
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 365);
    const since = Date.now() - days * 86400000;
    const [convs, msgs, leads, perDay, users] = await DB.batch([
      DB.prepare(`SELECT COUNT(*) AS n, SUM(CASE WHEN started_at >= ?${convArgs.length + 1} THEN 1 ELSE 0 END) AS fresh FROM conversations WHERE ${convWhere}${chanSql} AND last_at >= ?${convArgs.length + 1}`).bind(...convArgs, since),
      DB.prepare(`SELECT COUNT(*) AS n FROM messages WHERE role = 'user' AND at >= ?${convArgs.length + 1} AND conv_id IN (SELECT id FROM conversations WHERE ${convWhere}${chanSql})`).bind(...convArgs, since),
      DB.prepare(`SELECT kind, status, COUNT(*) AS n FROM leads WHERE ${own ? 'persona = ?1 AND sid = ?2' : 'persona = ?1'}${chanSql} AND created_at >= ?${convArgs.length + 1} GROUP BY kind, status`).bind(...convArgs, since),
      DB.prepare(`SELECT CAST((at + 18000000) / 86400000 AS INTEGER) AS day, COUNT(DISTINCT conv_id) AS chats, COUNT(*) AS msgs FROM messages WHERE role = 'user' AND at >= ?${convArgs.length + 1} AND conv_id IN (SELECT id FROM conversations WHERE ${convWhere}${chanSql}) GROUP BY day ORDER BY day`).bind(...convArgs, since),
      DB.prepare(`SELECT text FROM messages WHERE role = 'user' AND at >= ?${convArgs.length + 1} AND conv_id IN (SELECT id FROM conversations WHERE ${convWhere}${chanSql}) ORDER BY at DESC LIMIT 2000`).bind(...convArgs, since),
    ]);
    const topics = TOPICS.map(([label, re]) => ({ label, n: users.results.filter((r) => re.test(r.text || '')).length })).filter((t) => t.n).sort((a, b) => b.n - a.n);
    const L = { booking: { new: 0, done: 0, cancelled: 0 }, handover: { new: 0, done: 0, cancelled: 0 } };
    for (const r of leads.results) if (L[r.kind]) L[r.kind][r.status in L[r.kind] ? r.status : 'new'] += r.n;
    return json({
      days,
      conversations: convs.results[0].n || 0,
      newContacts: convs.results[0].fresh || 0,
      messages: msgs.results[0].n || 0,
      leads: L,
      perDay: perDay.results.map((r) => ({ day: new Date(r.day * 86400000).toISOString().slice(0, 10), chats: r.chats, msgs: r.msgs })),
      topics,
    });
  }

  if (path === '/api/dash/conversations') {
    const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 200);
    const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0);
    const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
    const qSql = q ? ` AND (contact LIKE ?${convArgs.length + 1} OR contact_name LIKE ?${convArgs.length + 1} OR id IN (SELECT conv_id FROM messages WHERE text LIKE ?${convArgs.length + 1}))` : '';
    const args = q ? [...convArgs, `%${q}%`] : convArgs;
    const r = await DB.prepare(`SELECT id, channel, contact, contact_name, started_at, last_at, msg_count, last_text FROM conversations WHERE ${convWhere}${chanSql}${qSql} ORDER BY last_at DESC LIMIT ${limit} OFFSET ${offset}`).bind(...args).all();
    return json({ items: r.results });
  }

  if (path === '/api/dash/conversation') {
    const id = url.searchParams.get('id') || '';
    const c = await DB.prepare(`SELECT id, channel, contact, contact_name, started_at, last_at FROM conversations WHERE id = ?${convArgs.length + 1} AND ${convWhere}`).bind(...convArgs, id).first();
    if (!c) return json({ error: 'not_found' }, 404);
    const m = await DB.prepare(`SELECT role, text, at FROM messages WHERE conv_id = ?1 ORDER BY at, id LIMIT 500`).bind(id).all();
    const l = await DB.prepare(`SELECT id, kind, name, detail, when_text, status, created_at FROM leads WHERE conv_id = ?1 ORDER BY created_at`).bind(id).all();
    return json({ conversation: c, messages: m.results, leads: l.results });
  }

  if (path === '/api/dash/leads' && request.method === 'GET') {
    const status = url.searchParams.get('status');
    const sSql = ['new', 'done', 'cancelled'].includes(status) ? ` AND status = '${status}'` : '';
    const r = await DB.prepare(`SELECT id, conv_id, channel, kind, name, detail, when_text, contact, status, created_at, updated_at FROM leads WHERE ${own ? 'persona = ?1 AND sid = ?2' : 'persona = ?1'}${chanSql}${sSql} ORDER BY created_at DESC LIMIT 300`).bind(...convArgs).all();
    return json({ items: r.results });
  }

  if (path === '/api/dash/leads' && request.method === 'POST') {
    let b; try { b = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
    if (!['new', 'done', 'cancelled'].includes(b.status) || !Number.isInteger(b.id)) return json({ error: 'bad_input' }, 400);
    const r = await DB.prepare(`UPDATE leads SET status = ?1, updated_at = ?2 WHERE id = ?3 AND ${own ? 'persona = ?4 AND sid = ?5' : 'persona = ?4'}`).bind(b.status, Date.now(), b.id, ...convArgs).run();
    return json({ ok: (r.meta && r.meta.changes) === 1 });
  }

  if (path === '/api/dash/settings') {
    if (own) return json({ error: 'forbidden' }, 403);
    const biz = await getBusiness(env, persona);
    if (!biz) return json({ error: 'not_found' }, 404);
    const client = Boolean(biz.fromDb);
    const type = client ? biz.type : SAMPLE_TYPE[persona] || 'other';
    const schema = infoSchema(type);
    let row;
    if (client) row = (await bizRows(env)).find((r) => r.id === persona);
    else row = await DB.prepare(`SELECT facts, staff_wa, info, updated_at FROM settings WHERE persona = ?1`).bind(persona).first();
    const baseFacts = client ? '' : PERSONAS[persona].facts;

    if (request.method === 'GET') {
      // Older records have only free text: it is shown under "Other information" until it is moved into the fields.
      let info = parseInfo(row && row.info);
      const legacy = !info && Boolean((row && row.facts) || baseFacts);
      if (!info) info = { other: (row && row.facts) || baseFacts };
      return json({
        client, type, schema, info, legacy, staff: staffList(row && row.staff_wa),
        intro: biz.intro, quick: biz.quick.map((q) => q.title),
        updatedAt: row ? row.updated_at : null, customised: client || Boolean(row && (row.facts || row.info)),
      });
    }
    if (request.method === 'POST') {
      let b; try { b = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
      if (!client && b.reset === true) {
        await DB.prepare(`DELETE FROM settings WHERE persona = ?1`).bind(persona).run();
        SETTINGS_CACHE.delete(persona);
        return json({ ok: true });
      }
      const staff = readStaff(b.staff !== undefined ? b.staff : b.staffWa);
      if (staff.error) return json(staff, 400);
      let info = null, facts;
      if (b.info && typeof b.info === 'object') {
        info = cleanInfo(type, b.info);
        facts = buildFacts(biz.business, type, info);
        if (!infoHasContent(info)) return json({ error: 'info_empty' }, 400);
      } else {
        facts = String(b.facts || '').trim(); // plain-text API, kept for scripts
        if (facts.length < 40) return json({ error: 'facts_length' }, 400);
      }
      if (facts.length > 12000) return json({ error: 'info_long' }, 400);
      const infoJson = info ? JSON.stringify(info) : null;
      if (client) {
        const intro = clip(b.intro, 1000);
        const quick = Array.isArray(b.quick) ? JSON.stringify(b.quick.map((q) => clip(q, 20)).filter(Boolean).slice(0, 3)) : null;
        await DB.prepare(`UPDATE businesses SET facts = ?1, info = ?2, staff_wa = ?3, intro = COALESCE(?4, intro), quick = COALESCE(?5, quick), updated_at = ?6 WHERE id = ?7`)
          .bind(facts, infoJson, staff.csv || null, intro || null, quick, Date.now(), persona).run();
        invalidateBiz();
      } else {
        await DB.prepare(`INSERT INTO settings (persona, facts, staff_wa, info, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(persona) DO UPDATE SET facts = ?2, staff_wa = ?3, info = ?4, updated_at = ?5`)
          .bind(persona, facts, staff.csv || null, infoJson, Date.now()).run();
        SETTINGS_CACHE.delete(persona);
      }
      return json({ ok: true, staff: staff.list });
    }
  }

  if (path === '/api/dash/whatsapp') {
    if (own) return json({ error: 'forbidden' }, 403);
    const biz = await getBusiness(env, persona);
    if (!biz) return json({ error: 'not_found' }, 404);
    const st = await waStatus(env, DB, biz);
    if (auth.role !== 'admin') delete st.detail; // Meta's raw error text is for the admin only
    return json(st);
  }

  if (path === '/api/dash/export') {
    const type = url.searchParams.get('type') === 'messages' ? 'messages' : 'leads';
    const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const fmt = (ms) => (ms ? new Date(ms + 18000000).toISOString().replace('T', ' ').slice(0, 16) : '');
    let rows;
    if (type === 'leads') {
      const r = await DB.prepare(`SELECT created_at, kind, status, name, detail, when_text, contact, channel FROM leads WHERE ${own ? 'persona = ?1 AND sid = ?2' : 'persona = ?1'} ORDER BY created_at DESC LIMIT 5000`).bind(...convArgs).all();
      rows = [['Received (PKT)', 'Type', 'Status', 'Name', 'Details', 'Requested time', 'WhatsApp', 'Channel'], ...r.results.map((x) => [fmt(x.created_at), x.kind === 'booking' ? 'Request' : 'Needs staff', x.status, x.name, x.detail, x.when_text, x.contact ? '+' + x.contact : '', x.channel])];
    } else {
      const r = await DB.prepare(`SELECT m.at, c.contact, c.contact_name, c.channel, m.role, m.text FROM messages m JOIN conversations c ON c.id = m.conv_id WHERE ${own ? 'c.persona = ?1 AND c.sid = ?2' : 'c.persona = ?1'} ORDER BY m.at DESC LIMIT 20000`).bind(...convArgs).all();
      rows = [['Time (PKT)', 'WhatsApp', 'Name', 'Channel', 'From', 'Message'], ...r.results.map((x) => [fmt(x.at), x.contact ? '+' + x.contact : '', x.contact_name, x.channel, x.role === 'user' ? 'Customer' : 'Sara', x.text])];
    }
    const csv = '﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n');
    return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${persona}-${type}.csv"`, 'cache-control': 'no-store' } });
  }

  return json({ error: 'not_found' }, 404);
}

/* ------------------------------------------------------------------ */
/* Businesses (SaaS): created in the admin dashboard, stored in D1     */
/* ------------------------------------------------------------------ */
const TYPES = {
  school: {
    label: 'School', kind: 'school', customer: 'parent', bookingNoun: 'campus visit',
    bookingFields: "the parent's full name, the child's name with their age or class, which campus or branch (if there is more than one), and a preferred day and time",
    topics: 'admissions, fees, timings and campuses', bookAction: 'request a campus visit',
    quick: ['Admission process', 'Fee structure', 'Request a visit'],
    rules: [
      'Never promise that a child will get admission; admission depends on the school\'s process and available seats.',
      'Fee concessions and scholarships are decided by the school office: say so and add the HANDOVER tag.',
      'Before anything else in an admission or visit request, check the child\'s age against the classes and age criteria in the facts. A baby (an age in months, under about 2 years) cannot join any class: congratulate the parent warmly, say the child is a little young to join just yet, and give the starting age only if the facts state it (if they do not, say the office can tell them the starting age; never guess one). Then do not ask for visit details: just offer to note the parent\'s name so the school can contact them when the child is old enough.',
    ],
    factsTemplate: `Name:
Classes offered:
Campuses (name, address, phone, Google Maps link):
School timings:
Office timings:
Admissions (open for which session, steps, documents needed):
Fees (admission fee, monthly tuition by class, annual charges, discounts):
Board / curriculum:
Facilities:
Transport:
Contact (WhatsApp, phone, email):`,
  },
  clinic: {
    label: 'Clinic', kind: 'clinic', customer: 'patient', bookingNoun: 'appointment',
    bookingFields: "the patient's full name, what the visit is for, and a preferred day and time",
    topics: 'treatments, fees and timings', bookAction: 'book an appointment',
    quick: ['Book appointment', 'Treatment fees', 'Timings & location'],
    rules: [
      'You are not a doctor. Never diagnose and never recommend medicines or doses. You may explain in general what a treatment involves and what it costs.',
      'Severe pain, swelling, heavy bleeding, an injury or any emergency: tell them to come in today or call the clinic now, offer the earliest slot, and add the HANDOVER tag.',
    ],
    factsTemplate: `Name:
Address and Google Maps link:
Timings (days and hours):
Doctors (name, qualification, days):
Treatments and fees:
Payment methods and instalments:
Contact (WhatsApp, phone):`,
  },
  realestate: {
    label: 'Real estate', kind: 'real estate agency', customer: 'client', bookingNoun: 'property viewing',
    bookingFields: "the client's full name, which property (or what they are looking for: buy or rent, area, size and budget), and a preferred day and time",
    topics: 'properties for sale or rent, prices and payment plans', bookAction: 'book a viewing',
    quick: ['Properties for sale', 'Properties for rent', 'Book a viewing'],
    rules: [
      'Only offer the listings in the facts. Never invent a property, price, size or availability. If nothing matches, say the team will look for options and add the HANDOVER tag.',
      'Prices are asking prices. Offers and negotiation go to the agent: add the HANDOVER tag.',
      'Never give legal, tax or investment advice, and never promise that a property will rise in value.',
    ],
    factsTemplate: `Name:
Office address and Google Maps link:
Office timings:
Listings for sale (code, type, size, area, asking price):
Listings for rent (code, type, area, rent, advance and deposit):
Projects and payment plans:
Commission:
Contact (WhatsApp, phone):`,
  },
  other: {
    label: 'Other business', kind: 'business', customer: 'customer', bookingNoun: 'appointment',
    bookingFields: "the customer's full name, what they need, and a preferred day and time",
    topics: 'our services, prices and timings', bookAction: 'book an appointment',
    quick: ['Our services', 'Prices', 'Book an appointment'],
    rules: [],
    factsTemplate: `Name:
What we do:
Address and Google Maps link:
Timings:
Services and prices:
Contact (WhatsApp, phone):`,
  },
};

/* Business info: type-specific fields a business fills in. Sara reads them as one fact sheet. */
const SAMPLE_TYPE = { clinic: 'clinic', school: 'school', realestate: 'realestate', albadar: 'school', usdental: 'clinic', usrealty: 'realestate' };
const F_LOCATIONS = (title, nameLabel, nameHint) => ({ key: 'locations', kind: 'rows', label: title, add: 'Add another', max: 12,
  cols: [
    { key: 'name', label: nameLabel, ph: nameHint },
    { key: 'address', label: 'Address', ph: 'Plot 12, Block 9, Gulshan-e-Iqbal, Karachi', wide: true },
    { key: 'phone', label: 'Phone', ph: '021 34567890' },
    { key: 'map', label: 'Google Maps link', ph: 'https://maps.app.goo.gl/…', fact: 'Google Maps' },
  ] });
const F_TIMINGS = (ph) => ({ key: 'timings', kind: 'rows', label: 'Timings', add: 'Add timings', max: 8,
  cols: [{ key: 'what', label: 'For', ph: ph }, { key: 'hours', label: 'Days and hours', ph: 'Mon to Fri, 8:00 am to 1:30 pm', wide: true }] });
const S_CONTACT = { title: 'Contact', fields: [
  { key: 'phone', kind: 'text', label: 'Phone for customers', ph: '021 34567890' },
  { key: 'email', kind: 'text', label: 'Email', ph: 'info@yourbusiness.com' },
  { key: 'website', kind: 'text', label: 'Website', ph: 'https://yourbusiness.com' },
] };
const INFO = {
  school: [
    { title: 'About the school', fields: [
      { key: 'about', kind: 'area', label: 'Short introduction', ph: 'Two or three lines parents should know about the school.' },
      { key: 'board', kind: 'text', label: 'Board or curriculum', ph: 'Matric (Sindh Board), Cambridge O Level' },
      { key: 'classes', kind: 'text', label: 'Classes offered', ph: 'Playgroup to Matric' },
    ] },
    { title: 'Campuses and timings', fields: [F_LOCATIONS('Campuses', 'Campus name', 'Main campus'), F_TIMINGS('School, office, Saturday')] },
    { title: 'Fees', fields: [
      { key: 'fees', kind: 'rows', label: 'Fee list', add: 'Add a fee', max: 30, cols: [{ key: 'item', label: 'Fee', ph: 'Class 1 to 5, monthly tuition', wide: true }, { key: 'amount', label: 'Amount', ph: 'Rs 4,500' }] },
      { key: 'feeNotes', kind: 'area', label: 'Fee notes', ph: 'Sibling discount 10%. Fees are due by the 10th of each month.' },
    ] },
    { title: 'Admissions', fields: [
      { key: 'admission', kind: 'area', label: 'How admission works', ph: '1. Collect the form from the office. 2. Entry test. 3. Interview with the principal.' },
      { key: 'documents', kind: 'area', label: 'Documents needed', ph: 'B-form, two photos, last school result' },
    ] },
    { title: 'More', fields: [
      { key: 'facilities', kind: 'text', label: 'Facilities', ph: 'Science labs, library, sports ground' },
      { key: 'transport', kind: 'text', label: 'Transport', ph: 'Van service in Gulshan and Johar' },
    ] },
    S_CONTACT,
  ],
  clinic: [
    { title: 'About the clinic', fields: [{ key: 'about', kind: 'area', label: 'Short introduction', ph: 'Two or three lines patients should know about the clinic.' }] },
    { title: 'Location and timings', fields: [F_LOCATIONS('Branches', 'Branch name', 'Main clinic'), F_TIMINGS('Clinic, Sunday')] },
    { title: 'Doctors', fields: [{ key: 'doctors', kind: 'rows', label: 'Doctors', add: 'Add a doctor', max: 20, cols: [{ key: 'name', label: 'Name', ph: 'Dr. Sana Ahmed' }, { key: 'about', label: 'Qualification or speciality', ph: 'BDS, orthodontist' }, { key: 'days', label: 'Days', ph: 'Mon, Wed, Fri' }] }] },
    { title: 'Treatments and fees', fields: [
      { key: 'services', kind: 'rows', label: 'Treatments', add: 'Add a treatment', max: 40, cols: [{ key: 'item', label: 'Treatment', ph: 'Scaling and polishing', wide: true }, { key: 'price', label: 'Fee', ph: 'Rs 4,000' }] },
      { key: 'payments', kind: 'text', label: 'Payment methods and instalments', ph: 'Cash, card, JazzCash. Instalments for braces.' },
    ] },
    S_CONTACT,
  ],
  realestate: [
    { title: 'About the agency', fields: [
      { key: 'about', kind: 'area', label: 'Short introduction', ph: 'Two or three lines clients should know about the agency.' },
      { key: 'areas', kind: 'text', label: 'Areas you deal in', ph: 'DHA Phase 6 and 8, Clifton, Bahria Town' },
    ] },
    { title: 'Office and timings', fields: [F_LOCATIONS('Offices', 'Office name', 'Head office'), F_TIMINGS('Office, Sunday')] },
    { title: 'Listings', fields: [
      { key: 'sale', kind: 'rows', label: 'For sale', add: 'Add a listing', max: 60, cols: [{ key: 'code', label: 'Code', ph: 'S-12' }, { key: 'what', label: 'Property', ph: '500 yd house, 5 bed', wide: true }, { key: 'area', label: 'Area', ph: 'DHA Phase 6' }, { key: 'price', label: 'Asking price', ph: 'Rs 9.5 crore' }] },
      { key: 'rent', kind: 'rows', label: 'For rent', add: 'Add a listing', max: 60, cols: [{ key: 'code', label: 'Code', ph: 'R-04' }, { key: 'what', label: 'Property', ph: '3 bed flat, 2nd floor', wide: true }, { key: 'area', label: 'Area', ph: 'Clifton Block 5' }, { key: 'price', label: 'Rent and advance', ph: 'Rs 180,000 a month, 3 months advance' }] },
      { key: 'projects', kind: 'area', label: 'Projects and payment plans', ph: 'Project name, sizes, down payment and instalments' },
      { key: 'commission', kind: 'text', label: 'Commission', ph: '1% from buyer and seller' },
    ] },
    S_CONTACT,
  ],
  other: [
    { title: 'About the business', fields: [{ key: 'about', kind: 'area', label: 'What you do', ph: 'Two or three lines customers should know.' }] },
    { title: 'Location and timings', fields: [F_LOCATIONS('Locations', 'Location name', 'Main branch'), F_TIMINGS('Shop, Sunday')] },
    { title: 'Services and prices', fields: [{ key: 'services', kind: 'rows', label: 'Services', add: 'Add a service', max: 40, cols: [{ key: 'item', label: 'Service', ph: 'Service name', wide: true }, { key: 'price', label: 'Price', ph: 'Rs 2,000' }] }] },
    S_CONTACT,
  ],
};
const OTHER_FIELD = { key: 'other', kind: 'area', label: 'Other information', ph: 'Anything else customers ask about that does not fit above.', big: true };
function infoSchema(type) {
  return [...(INFO[type] || INFO.other), { title: 'Other information', hint: 'Anything customers ask about that has no place above. Write each point on its own line.', fields: [OTHER_FIELD] }];
}
const LIMIT = { text: 300, area: 4000, cell: 400 };
function parseInfo(raw) {
  if (!raw) return null;
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : null; } catch { return null; }
}
// Keep only the fields this type has, trimmed and capped.
function cleanInfo(type, input) {
  const out = {};
  for (const sec of infoSchema(type)) {
    for (const f of sec.fields) {
      const v = input[f.key];
      if (f.kind === 'rows') {
        const rows = (Array.isArray(v) ? v : []).map((r) => {
          const o = {};
          for (const c of f.cols) { const x = clip(r && r[c.key], LIMIT.cell); if (x) o[c.key] = x; }
          return o;
        }).filter((o) => Object.keys(o).length).slice(0, f.max);
        if (rows.length) out[f.key] = rows;
      } else {
        const x = String(v == null ? '' : v).replace(/\r/g, '').trim().slice(0, f.kind === 'area' ? (f.big ? 10000 : LIMIT.area) : LIMIT.text);
        if (x) out[f.key] = x;
      }
    }
  }
  return out;
}
const infoHasContent = (info) => Object.keys(info).length > 0;
// The fact sheet Sara reads, written from the fields.
function buildFacts(name, type, info) {
  const lines = [`Name: ${name}`];
  for (const sec of infoSchema(type)) {
    for (const f of sec.fields) {
      const v = info[f.key];
      if (!v) continue;
      if (f.kind === 'rows') {
        lines.push(`${f.label}:`);
        for (const r of v) lines.push('- ' + f.cols.filter((c) => r[c.key]).map((c) => `${c.fact || c.label}: ${r[c.key]}`).join('; '));
      } else if (f.key === 'other') lines.push('', v);
      else lines.push(v.includes('\n') ? `${f.label}:\n${v}` : `${f.label}: ${v}`);
    }
  }
  return lines.join('\n').trim();
}

// Up to five Pakistani mobile numbers for staff alerts, stored as "923001234567,923331234567".
function readStaff(input) {
  const raw = Array.isArray(input) ? input : String(input || '').split(',');
  const list = [];
  for (let i = 0; i < raw.length; i++) {
    const n = normalizeStaff(raw[i]);
    if (!n) continue;
    if (!/^923\d{9}$/.test(n)) return { error: 'staff_number', index: i };
    if (!list.includes(n)) list.push(n);
  }
  if (list.length > 5) return { error: 'staff_too_many' };
  return { list, csv: list.join(',') };
}

/* Per-business WhatsApp credentials. A business on its own Meta account brings its own access token
   (and app secret); they are stored encrypted (AES-GCM, key derived from ADMIN_KEY). Others use ours. */
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
let SEAL_KEY = null;
async function sealKey(env) {
  if (!env.ADMIN_KEY) throw new Error('ADMIN_KEY is needed to store secrets');
  if (!SEAL_KEY || SEAL_KEY.for !== env.ADMIN_KEY) {
    const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('sara-secrets:' + env.ADMIN_KEY));
    SEAL_KEY = { for: env.ADMIN_KEY, key: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']) };
  }
  return SEAL_KEY.key;
}
async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await sealKey(env), new TextEncoder().encode(text)));
  return 'v1:' + b64(iv) + ':' + b64(ct);
}
async function unseal(env, stored) {
  const m = /^v1:([^:]+):(.+)$/.exec(String(stored || ''));
  if (!m) return '';
  try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(m[1]) }, await sealKey(env), unb64(m[2]))); }
  catch (err) { console.error('Could not unseal a stored secret', String(err)); return ''; }
}
const CRED_CACHE = new Map();
// Token and app secret for a phone number: the business's own if it has them, otherwise ours.
async function waCreds(env, pnid) {
  const id = String(pnid || '');
  let own = CRED_CACHE.get(id);
  if (!own || Date.now() - own.at > 30000) {
    const row = id ? (await bizRows(env)).find((r) => r.wa_phone_id === id) : null;
    own = { at: Date.now(), token: row && row.wa_token ? await unseal(env, row.wa_token) : '', secret: row && row.wa_secret ? await unseal(env, row.wa_secret) : '' };
    CRED_CACHE.set(id, own);
  }
  // Only the business's own values are cached; ours always come fresh from the environment.
  return { token: own.token || env.WHATSAPP_TOKEN || '', secret: own.secret, own: Boolean(own.token) };
}

/* WhatsApp connection: is a number linked, can the token reach it at Meta, and are messages arriving? */
const WA_CACHE = new Map();
async function waStatus(env, DB, biz) {
  let last = null;
  try { const r = await DB.prepare(`SELECT MAX(last_at) AS t FROM conversations WHERE persona = ?1 AND channel = 'whatsapp'`).bind(biz.id).first(); last = (r && r.t) || null; } catch { last = null; }
  const pid = phoneIdFor(env, biz.id, biz);
  const base = { lastMessageAt: last, phoneId: pid || '' };
  if (!pid) return { ...base, state: 'not_linked' };
  const { token, own } = await waCreds(env, pid);
  base.ownToken = own;
  if (!token) return { ...base, state: 'no_token' };
  const hit = WA_CACHE.get(pid);
  if (hit && Date.now() < hit.until) return { ...base, ...hit.value };
  let value;
  try {
    const res = await fetch(graphUrl(env, `${pid}?fields=display_phone_number,verified_name,quality_rating,status,name_status`), { headers: { authorization: `Bearer ${token}` } });
    const d = await res.json().catch(() => ({}));
    if (res.ok) {
      const st = String(d.status || 'CONNECTED').toUpperCase();
      value = { state: st === 'CONNECTED' ? 'connected' : 'attention', metaStatus: st, number: d.display_phone_number || '', name: d.verified_name || '', quality: d.quality_rating || '', nameStatus: d.name_status || '' };
    } else value = { state: 'error', detail: clip((d.error && d.error.message) || `Meta answered ${res.status}`, 300) };
  } catch (err) { value = { state: 'error', detail: 'Could not reach Meta: ' + clip(String(err), 200) }; }
  WA_CACHE.set(pid, { until: Date.now() + (value.state === 'connected' ? 300000 : 60000), value });
  return { ...base, ...value };
}

const SLUG_RE = /^[a-z][a-z0-9]{2,29}$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function defaultIntro(name, type) {
  const t = TYPES[type] || TYPES.other;
  return `Assalam-o-Alaikum! I'm Sara, the AI assistant for *${name}*.\n\nAsk me about ${t.topics}, or ${t.bookAction}. English and Roman Urdu both work.`;
}

function personaFromRow(r) {
  const t = TYPES[r.type] || TYPES.other;
  let quick = [];
  try { quick = JSON.parse(r.quick || '[]'); } catch { quick = []; }
  if (!Array.isArray(quick) || !quick.length) quick = t.quick;
  const noun = r.booking_noun || t.bookingNoun;
  const confirm = Number(r.confirm) !== 0;
  return {
    id: r.id,
    label: t.label,
    type: r.type,
    business: r.name,
    kind: t.kind,
    customer: t.customer,
    bookingNoun: confirm && !/request$/.test(noun) ? noun + ' request' : noun,
    bookingFields: t.bookingFields,
    intro: r.intro || defaultIntro(r.name, r.type),
    quick: quick.slice(0, 3).map((title, i) => ({ id: 'q:' + i, title: clip(title, 20) })),
    location: null,
    rules: [
      ...t.rules,
      'When they ask where you are or for directions, give the address and the Google Maps link from the facts exactly as written, if the facts have one.',
      ...(confirm ? [`A ${noun} is a request, not a fixed slot: say the team will confirm the time on WhatsApp. Add the BOOK tag once you have every detail.`] : []),
    ],
    facts: r.facts || '',
    confirmNote: confirm ? `Our team will confirm the ${noun} time with you here on WhatsApp.` : undefined,
    confirmNoteRoman: confirm ? `Hamari team aap se isi WhatsApp par ${noun} ka time confirm karegi.` : undefined,
    hidden: true,
    staffWa: r.staff_wa || '',
    waPhoneId: r.wa_phone_id || '',
    accent: HEX_RE.test(r.accent || '') ? r.accent : '',
    status: r.status || 'active',
    fromDb: true,
  };
}

const BIZ_CACHE = { at: 0, rows: null };
async function bizRows(env) {
  let DB = null;
  try { DB = await db(env); } catch { DB = null; }
  if (!DB) return [];
  if (BIZ_CACHE.rows && Date.now() - BIZ_CACHE.at < 30000) return BIZ_CACHE.rows;
  const r = await DB.prepare(`SELECT * FROM businesses ORDER BY created_at`).all();
  BIZ_CACHE.rows = r.results; BIZ_CACHE.at = Date.now();
  return BIZ_CACHE.rows;
}
function invalidateBiz() { BIZ_CACHE.rows = null; SETTINGS_CACHE.clear(); CRED_CACHE.clear(); }

// One business by id: the database first, then the built-in samples.
async function getBusiness(env, id) {
  if (!id || typeof id !== 'string') return null;
  const row = (await bizRows(env)).find((r) => r.id === id);
  if (row) return personaFromRow(row);
  return PERSONAS[id] ? effectivePersona(env, PERSONAS[id]) : null;
}
async function allBusinessIds(env) {
  const ids = new Set(Object.keys(PERSONAS));
  for (const r of await bizRows(env)) ids.add(r.id);
  return [...ids];
}

// Al-Badar was built before the database existed: copy it in once so it is managed like any client.
async function seedBusinesses(DB) {
  const p = PERSONAS.albadar;
  if (!p) return;
  await DB.prepare(`INSERT OR IGNORE INTO businesses (id, name, type, booking_noun, confirm, intro, quick, facts, staff_wa, wa_phone_id, accent, status, created_at, updated_at)
    VALUES ('albadar', ?1, 'school', 'campus visit', 1, ?2, ?3,
      COALESCE((SELECT facts FROM settings WHERE persona = 'albadar'), ?4),
      (SELECT staff_wa FROM settings WHERE persona = 'albadar'), NULL, '#0E6B5C', 'active', ?5, ?5)`)
    .bind(p.business, p.intro, JSON.stringify(p.quick.map((q) => q.title)), p.facts, Date.now()).run();
}

async function businessUsage(DB) {
  const since = Date.now() - 30 * 86400000;
  const [c, l, m] = await DB.batch([
    DB.prepare(`SELECT persona, COUNT(*) AS n FROM conversations WHERE last_at >= ?1 AND channel != 'web' GROUP BY persona`).bind(since),
    DB.prepare(`SELECT persona, COUNT(*) AS n FROM leads WHERE status = 'new' GROUP BY persona`),
    DB.prepare(`SELECT persona, COUNT(*) AS n FROM messages WHERE at >= ?1 AND role = 'user' AND conv_id NOT LIKE 'web:%' GROUP BY persona`).bind(since),
  ]);
  const map = (res) => Object.fromEntries(res.results.map((x) => [x.persona, x.n]));
  return { chats: map(c), waiting: map(l), messages: map(m) };
}

function normalizeStaff(v) {
  let staff = String(v || '').replace(/\D/g, '');
  if (staff.startsWith('03') && staff.length === 11) staff = '92' + staff.slice(1);
  return staff;
}

async function adminBusinessApi(request, env, url, path) {
  let DB;
  try { DB = await db(env); } catch { return json({ error: 'database_error' }, 503); }
  if (!DB) return json({ error: 'no_database' }, 503);

  if (path === '/api/dash/types') {
    return json({ types: Object.entries(TYPES).map(([id, t]) => ({ id, label: t.label, bookingNoun: t.bookingNoun, quick: t.quick, intro: defaultIntro('{name}', id) })) });
  }

  if (path === '/api/dash/businesses' && request.method === 'GET') {
    const rows = await bizRows(env);
    const usage = await businessUsage(DB);
    const items = [];
    const was = await Promise.all(rows.map((r) => waStatus(env, DB, personaFromRow(r))));
    for (const [i, r] of rows.entries()) {
      items.push({
        id: r.id, name: r.name, type: r.type, status: r.status, bookingNoun: r.booking_noun, confirm: Number(r.confirm) !== 0,
        intro: r.intro || '', quick: (() => { try { return JSON.parse(r.quick || '[]'); } catch { return []; } })(),
        hasInfo: Boolean(r.facts), staff: staffList(r.staff_wa), waPhoneId: r.wa_phone_id || '', accent: r.accent || '', createdAt: r.created_at, updatedAt: r.updated_at,
        wabaId: r.waba_id || '', waTokenSet: Boolean(r.wa_token), waSecretSet: Boolean(r.wa_secret),
        key: await businessKey(env, r.id), whatsapp: was[i],
        chats30: usage.chats[r.id] || 0, messages30: usage.messages[r.id] || 0, waiting: usage.waiting[r.id] || 0,
      });
    }
    return json({ items, origin: url.origin });
  }

  if (path === '/api/dash/businesses' && request.method === 'POST') {
    let b; try { b = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
    const creating = !b.existing;
    const id = String(b.id || '').trim().toLowerCase();
    const name = clip(b.name, 80);
    const type = TYPES[b.type] ? b.type : null;
    const problems = [];
    if (!SLUG_RE.test(id)) problems.push('id');
    if (name.length < 2) problems.push('name');
    if (!type) problems.push('type');
    // Business info is filled in on its own page; plain facts may still come from scripts.
    const facts = b.facts == null ? null : String(b.facts).trim();
    if (facts !== null && facts.length > 12000) problems.push('facts');
    const staff = readStaff(b.staff !== undefined ? b.staff : b.staffWa);
    if (staff.error) problems.push('staff');
    const waPhoneId = String(b.waPhoneId || '').trim();
    if (waPhoneId && !/^\d{6,25}$/.test(waPhoneId)) problems.push('waPhoneId');
    // Own Meta account: token and app secret are write-only (never sent back). Empty means "keep".
    const wabaId = String(b.wabaId || '').trim();
    if (wabaId && !/^\d{6,25}$/.test(wabaId)) problems.push('wabaId');
    const waToken = String(b.waToken || '').trim();
    if (waToken && !/^[A-Za-z0-9_\-.|]{40,1000}$/.test(waToken)) problems.push('waToken');
    const waSecret = String(b.waAppSecret || '').trim().toLowerCase();
    if (waSecret && !/^[a-f0-9]{32}$/.test(waSecret)) problems.push('waAppSecret');
    const quick = (Array.isArray(b.quick) ? b.quick : []).map((q) => clip(q, 20)).filter(Boolean).slice(0, 3);
    const accent = HEX_RE.test(b.accent || '') ? b.accent : '';
    const noun = clip(b.bookingNoun, 30).toLowerCase().replace(/\s+request$/, '');
    const intro = clip(b.intro, 1000);
    if (problems.length) return json({ error: 'invalid', fields: problems }, 400);

    const rows = await bizRows(env);
    const exists = rows.some((r) => r.id === id);
    if (creating && (exists || PERSONAS[id])) return json({ error: 'id_taken', fields: ['id'] }, 409);
    if (!creating && !exists) return json({ error: 'not_found' }, 404);
    if (waPhoneId && rows.some((r) => r.wa_phone_id === waPhoneId && r.id !== id)) return json({ error: 'phone_taken', fields: ['waPhoneId'] }, 409);

    const now = Date.now();
    // Editing keeps the business info unless plain facts were sent.
    await DB.prepare(`INSERT INTO businesses (id, name, type, booking_noun, confirm, intro, quick, facts, staff_wa, wa_phone_id, accent, status, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, COALESCE(?8, ''), ?9, ?10, ?11, 'active', ?12, ?12)
      ON CONFLICT(id) DO UPDATE SET name = ?2, type = ?3, booking_noun = ?4, confirm = ?5, intro = ?6, quick = ?7, facts = COALESCE(?8, facts), info = CASE WHEN ?8 IS NULL THEN info ELSE NULL END, staff_wa = ?9, wa_phone_id = ?10, accent = ?11, updated_at = ?12`)
      .bind(id, name, type, noun || null, b.confirm === false ? 0 : 1, intro || null, JSON.stringify(quick), facts, staff.csv || null, waPhoneId || null, accent || null, now).run();
    invalidateBiz();
    if (waPhoneId) WA_CACHE.delete(waPhoneId);
    // Own Meta credentials: replace, keep or remove.
    const sets = [], vals = [];
    if (waToken) { sets.push('wa_token = ?'); vals.push(await seal(env, waToken)); } else if (b.clearWaToken === true) sets.push('wa_token = NULL');
    if (waSecret) { sets.push('wa_secret = ?'); vals.push(await seal(env, waSecret)); } else if (b.clearWaAppSecret === true) sets.push('wa_secret = NULL');
    sets.push('waba_id = ?'); vals.push(wabaId || null);
    await DB.prepare(`UPDATE businesses SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
    invalidateBiz();
    if (waPhoneId) WA_CACHE.delete(waPhoneId);
    // With its own token and account ID, subscribe our webhook to that WhatsApp account so messages reach Sara.
    let subscribe = null;
    if (wabaId && (waToken || b.resubscribe === true)) {
      const token = waToken || (await waCreds(env, waPhoneId)).token;
      try {
        const res = await fetch(graphUrl(env, `${wabaId}/subscribed_apps`), { method: 'POST', headers: { authorization: `Bearer ${token}` } });
        const d = await res.json().catch(() => ({}));
        subscribe = res.ok && d.success !== false ? 'ok' : clip((d.error && d.error.message) || `Meta answered ${res.status}`, 300);
      } catch (err) { subscribe = 'Could not reach Meta: ' + clip(String(err), 200); }
    }
    return json({ ok: true, id, key: await businessKey(env, id), subscribe });
  }

  if (path === '/api/dash/businesses/status' && request.method === 'POST') {
    let b; try { b = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
    if (!['active', 'paused'].includes(b.status)) return json({ error: 'bad_input' }, 400);
    const r = await DB.prepare(`UPDATE businesses SET status = ?1, updated_at = ?2 WHERE id = ?3`).bind(b.status, Date.now(), String(b.id || '')).run();
    invalidateBiz();
    return json({ ok: (r.meta && r.meta.changes) === 1 });
  }
  return json({ error: 'not_found' }, 404);
}

/* Public, read-only info a chat page or website widget needs. */
async function publicBusiness(env, id) {
  const p = await getBusiness(env, id);
  const cors = (res) => { res.headers.set('access-control-allow-origin', '*'); return res; };
  if (!p) return cors(json({ error: 'not_found' }, 404));
  return cors(json({
    id: p.id, label: p.label, business: p.business, customer: p.customer, bookingNoun: p.bookingNoun,
    intro: p.intro, quick: p.quick.map((q) => q.title), location: p.location || null, hidden: Boolean(p.hidden),
    accent: p.accent || '', status: p.status || 'active',
  }));
}

export { parseReply, extractText, normalizeHistory, systemPrompt, PERSONAS, detectPersona, cleanHistory, inventedPrices, review, safeFallback, personaFromRow, TYPES, defaultIntro };
