import { parseWhatsApp, parseMbox, parseAiExportJson, sha256Hex } from './parsers.js';
import { parseAppleHealthXmlText } from './apple-health.js';

// Crisp inline sample document/photo graphics (generated locally as data URLs so zero network calls happen)
function makeSvgDataUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
}

const SAMPLE_BOARDING_PASS = makeSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="520" height="280" viewBox="0 0 520 280">
  <rect width="520" height="280" fill="#EAEFF3"/>
  <rect x="24" y="24" width="472" height="232" rx="6" fill="#FFFFFF" stroke="#C7D2DC" stroke-width="1.5"/>
  <rect x="24" y="24" width="472" height="44" rx="6" fill="#16212C"/>
  <rect x="24" y="56" width="472" height="12" fill="#16212C"/>
  <text x="44" y="51" font-family="sans-serif" font-size="13" font-weight="600" fill="#FFFFFF">BOARDING PASS  TP 1352</text>
  <text x="390" y="51" font-family="monospace" font-size="12" fill="#B6C6D6">14 MAR 2024</text>
  <text x="44" y="114" font-family="sans-serif" font-size="34" font-weight="700" fill="#16212C">LHR</text>
  <text x="148" y="108" font-family="sans-serif" font-size="16" fill="#526272">to</text>
  <text x="190" y="114" font-family="sans-serif" font-size="34" font-weight="700" fill="#16212C">LIS</text>
  <text x="44" y="140" font-family="sans-serif" font-size="12" fill="#526272">London Heathrow</text>
  <text x="190" y="140" font-family="sans-serif" font-size="12" fill="#526272">Lisbon Humberto Delgado</text>
  <line x1="44" y1="164" x2="476" y2="164" stroke="#D8E1E8" stroke-dasharray="4 4"/>
  <text x="44" y="190" font-family="sans-serif" font-size="11" fill="#526272">PASSENGER</text>
  <text x="44" y="209" font-family="sans-serif" font-size="15" font-weight="600" fill="#16212C">PRIYA NAIR</text>
  <text x="230" y="190" font-family="sans-serif" font-size="11" fill="#526272">SEAT</text>
  <text x="230" y="209" font-family="monospace" font-size="15" font-weight="600" fill="#16212C">14A</text>
  <text x="330" y="190" font-family="sans-serif" font-size="11" fill="#526272">BOOKING REF</text>
  <text x="330" y="209" font-family="monospace" font-size="15" font-weight="600" fill="#1A56DB">K8M4PR</text>
  <text x="44" y="238" font-family="monospace" font-size="10" fill="#7D8C9A">Sample photo embedded inside WhatsApp_Chat_Priya_Arjun.zip</text>
</svg>`);

const SAMPLE_LEASE_DOC = makeSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="520" height="280" viewBox="0 0 520 280">
  <rect width="520" height="280" fill="#E6ECEF"/>
  <rect x="34" y="20" width="452" height="240" fill="#FFFFFF" stroke="#C5D0DA" stroke-width="1.5"/>
  <text x="58" y="56" font-family="Georgia, serif" font-size="18" font-weight="700" fill="#16212C">Residential Tenancy Agreement</text>
  <line x1="58" y1="70" x2="462" y2="70" stroke="#16212C" stroke-width="1.2"/>
  <text x="58" y="98" font-family="sans-serif" font-size="12" fill="#526272">Property: Flat 4B, 18 Camden Road, London NW1</text>
  <text x="58" y="120" font-family="sans-serif" font-size="12" fill="#526272">Joint Tenants: Priya Nair &amp; Arjun Mehta</text>
  <text x="58" y="142" font-family="sans-serif" font-size="12" fill="#526272">Term: 01 September 2024 to 31 August 2025</text>
  <rect x="58" y="166" width="180" height="58" fill="#F5F7F8" stroke="#D0DAE2"/>
  <text x="70" y="185" font-family="sans-serif" font-size="10" fill="#526272">Signed (Tenant 1)</text>
  <text x="70" y="210" font-family="Georgia, serif" font-style="italic" font-size="17" fill="#1A56DB">Priya Nair</text>
  <rect x="256" y="166" width="206" height="58" fill="#F5F7F8" stroke="#D0DAE2"/>
  <text x="268" y="185" font-family="sans-serif" font-size="10" fill="#526272">Signed (Tenant 2)</text>
  <text x="268" y="210" font-family="Georgia, serif" font-style="italic" font-size="17" fill="#1A56DB">Arjun Mehta</text>
  <text x="58" y="246" font-family="monospace" font-size="10" fill="#1B6B4A">Counter-signed copy received 19 Aug 2024</text>
</svg>`);

const SAMPLE_KEYS_PHOTO = makeSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="520" height="280" viewBox="0 0 520 280">
  <rect width="520" height="280" fill="#DCE4EA"/>
  <rect x="28" y="24" width="464" height="232" rx="4" fill="#F7F9FA" stroke="#C5D0DA"/>
  <circle cx="152" cy="132" r="46" fill="none" stroke="#16212C" stroke-width="5"/>
  <circle cx="152" cy="132" r="14" fill="none" stroke="#16212C" stroke-width="3"/>
  <rect x="195" y="124" width="128" height="16" rx="3" fill="#16212C"/>
  <rect x="275" y="140" width="12" height="20" fill="#16212C"/>
  <rect x="300" y="140" width="12" height="26" fill="#16212C"/>
  <rect x="352" y="96" width="110" height="72" rx="6" fill="#1B6B4A"/>
  <text x="372" y="128" font-family="sans-serif" font-size="13" font-weight="700" fill="#FFFFFF">FLAT 4B</text>
  <text x="372" y="148" font-family="monospace" font-size="11" fill="#D4EDE1">18 CAMDEN</text>
  <text x="48" y="232" font-family="sans-serif" font-size="12" fill="#526272">Move-in day keys, September 1, 2024 (IMG_4819.jpg)</text>
</svg>`);

export const SAMPLE_WHATSAPP_RAW = `[14/03/24, 09:12:04] Priya Nair: <attached: 0004-BOARDING-PASS.jpg>
Landed safely in Lisbon. Passport control only took 10 minutes!
[14/03/24, 09:14:22] Arjun Mehta: Huge relief. Grab a cab to the flat in Alfama, I left the spare key with the cafe downstairs.
[14/03/24, 09:16:08] Priya Nair: On my way now. Still cannot believe we pulled off a week away together before my contract ends.
[18/03/24, 19:45:11] Arjun Mehta: Saved the restaurant receipt from Bairro Alto and our ferry tickets in the shared folder just in case we need travel history later.
[18/03/24, 19:47:30] Priya Nair: Smart. The immigration checklist asks for dated trips and joint bookings across at least 12 months.
[02/06/24, 11:20:44] Priya Nair: Good news from the letting agent! They accepted our joint offer for Flat 4B on Camden Road.
[02/06/24, 11:21:19] Arjun Mehta: Wait really? After three rejections in two weeks! Sending my half of the holding deposit right now.
[02/06/24, 11:24:05] Priya Nair: Already confirmed our names will both be on the tenancy agreement and council tax bill from day one.
[19/08/24, 16:03:12] Arjun Mehta: <attached: 0019-LEASE-SIGNED.jpg>
Both signatures are on the counter-signed copy. Putting the original PDF in our visa folder too.
[19/08/24, 16:05:49] Priya Nair: Downloaded it. One less thing to chase when we assemble the application in spring.
[01/09/24, 10:38:51] Priya Nair: <attached: 0024-FLAT-KEYS.jpg>
Officially picked up the keys! The movers are running 20 minutes late so I am grabbing coffee across the street.
[01/09/24, 10:40:14] Arjun Mehta: Pick up two flat whites, I am five minutes away in the Zipvan with the bookshelves.
[12/11/24, 20:11:02] Arjun Mehta: Just added you to the joint Monzo account for rent and groceries. Card should arrive by Friday.
[12/11/24, 20:13:40] Priya Nair: Got the app notification. First standing order for October rent is already visible on both statements.
[24/12/24, 14:22:18] Priya Nair: My parents loved meeting you over lunch. Mum already asked when we are visiting Kochi next winter.
[24/12/24, 14:25:09] Arjun Mehta: Tell her December 2025 is locked in as soon as the visa renewal clears.
[15/02/25, 08:50:19] Priya Nair: Solicitor emailed the final document list. She wants a clean PDF of selected WhatsApp chats covering March 2024 to February 2025, not loose screenshots.
[15/02/25, 08:52:47] Arjun Mehta: Exported the chat ZIP from my phone and it gave me a giant plain text file plus hundreds of photos. No way I am uploading our messages to a random site.
[15/02/25, 08:56:12] Priya Nair: Found Folio, turned off Wi-Fi to verify it actually works offline, bookmarked the 4 key milestones, and exported a 6-page PDF with timestamps and a SHA-256 hash.`;

export const SAMPLE_MBOX_RAW = `From 1849201948102@xxx Mon Jan 15 09:42:10 +0000 2024
From: "Hannah Brooks (People Ops)" <hannah@northstar-labs.example>
To: "Sam Carter" <sam.carter@northstar-labs.example>
Subject: Signed Equity Grant Agreement & Vesting Schedule (2024)
Date: Mon, 15 Jan 2024 09:42:10 +0000
X-Gmail-Labels: Inbox,Contracts,Important
Content-Type: text/plain; charset="UTF-8"

Hi Sam,

Attached is your counter-signed 2024 Option Grant Agreement (Grant #NS-2024-0418) for 12,500 ISO shares at a strike price of $2.14.

Key dates for your personal records:
- Vesting start date: 01 Feb 2024
- 1-year cliff: 01 Feb 2025 (25%)
- Exercise window after departure: 90 days unless extended in writing

Please save a personal copy outside your work inbox before any account changes.

Best,
Hannah

Content-Disposition: attachment; filename="Grant_NS-2024-0418_Signed.pdf"

From 1849201948103@xxx Wed Apr 10 14:18:05 +0000 2024
From: "Payroll Desk" <payroll@northstar-labs.example>
To: "Sam Carter" <sam.carter@northstar-labs.example>
Subject: 2023 Form W-2 and Bonus Tax Withholding Summary
Date: Wed, 10 Apr 2024 14:18:05 +0000
X-Gmail-Labels: Inbox,Tax 2024
Content-Type: text/plain; charset="UTF-8"

Sam,

Your corrected 2023 Form W-2 (Box 12 code DD updated) is ready for your accountant. The Q1 performance bonus withholding was processed at the supplemental 22% federal rate.

Keep this confirmation email alongside the attached summary PDF for your 2024 filing.

Payroll Team

Content-Disposition: attachment; filename="W2_2023_Corrected_Carter.pdf"

From 1849201948104@xxx Tue Jul 23 17:04:41 +0000 2024
From: "Sam Carter" <sam.carter@northstar-labs.example>
To: "David Lin" <david@northstar-labs.example>
Subject: Re: API Migration Postmortem and Sign-off
Date: Tue, 23 Jul 2024 17:04:41 +0000
X-Gmail-Labels: Sent,Engineering
Content-Type: text/plain; charset="UTF-8"

David,

Confirmed the v2 billing webhooks cut over at 14:00 UTC with zero dropped invoices. Latency dropped from 640ms p95 to 118ms p95 across EU and US regions.

I have archived the rollback runbook and Terraform state notes in the internal wiki.

Sam

From 1849201948105@xxx Fri Oct 04 11:30:22 +0000 2024
From: "Travel & Expense" <expenses@northstar-labs.example>
To: "Sam Carter" <sam.carter@northstar-labs.example>
Subject: Reimbursement Approved: Berlin Customer Summit ($1,482.50)
Date: Fri, 04 Oct 2024 11:30:22 +0000
X-Gmail-Labels: Inbox,Receipts
Content-Type: text/plain; charset="UTF-8"

Your expense report #EXP-9921 ($1,482.50) for flights and hotel in Berlin has been approved and queued for the Oct 15 payroll deposit.

Breakdown:
- Flight (Lufthansa LH401): $942.00
- Hotel (3 nights, Mitte): $468.50
- Rail & transit passes: $72.00

From 1849201948106@xxx Mon Nov 18 16:55:00 +0000 2024
From: "Hannah Brooks (People Ops)" <hannah@northstar-labs.example>
To: "Sam Carter" <sam.carter@northstar-labs.example>
Subject: Offboarding Checklist & Final PTO Payout Confirmation
Date: Mon, 18 Nov 2024 16:55:00 +0000
X-Gmail-Labels: Inbox,Contracts,Important
Content-Type: text/plain; charset="UTF-8"

Hi Sam,

Thanks for a smooth handover. Confirming your final employment date is November 29, 2024, and your accrued 11.5 unused PTO days ($4,910.40 gross) will be paid on the final check.

Your Google Workspace account closes on December 6. Remember to run Google Takeout for your own HR, tax, and equity emails before then.

All the best,
Hannah

From 1849201948107@xxx Thu Nov 28 08:15:30 +0000 2024
From: "Clara Vance (CPA)" <clara@vance-tax.example>
To: "Sam Carter" <sam.carter@northstar-labs.example>
Subject: Docs needed before you exercise your Northstar options
Date: Thu, 28 Nov 2024 08:15:30 +0000
X-Gmail-Labels: Inbox,Tax 2024,Important
Content-Type: text/plain; charset="UTF-8"

Sam,

Before you exercise your vested ISO shares in January, send me:
1. The original grant notice with strike price ($2.14)
2. Latest 409A fair market value letter
3. Your final 2024 pay stub for AMT calculation

Once I have those three PDFs, we can run exact AMT numbers in 15 minutes.

Clara`;

export const SAMPLE_CHATGPT_JSON = [
  {
    id: 'conv-postgres-01',
    title: 'Zero-downtime Postgres column rename plan',
    create_time: 1730908800,
    current_node: 'n4',
    mapping: {
      root: { id: 'root', parent: null, children: ['n1'], message: null },
      n1: {
        id: 'n1',
        parent: 'root',
        children: ['n2'],
        message: {
          author: { role: 'user' },
          create_time: 1730908810,
          content: {
            parts: [
              'We have a 90M-row invoices table in Postgres 16 and need to rename `cust_ref` to `customer_reference` without locking writes during business hours. Give me the exact multi-step migration.',
            ],
          },
        },
      },
      n2: {
        id: 'n2',
        parent: 'n1',
        children: ['n3'],
        message: {
          author: { role: 'assistant' },
          create_time: 1730908845,
          content: {
            parts: [
              'Do not run `ALTER TABLE ... RENAME COLUMN` directly while the old application version is still serving traffic. Use an expand-and-contract sequence:\n\n1. Add the new nullable column (`ALTER TABLE invoices ADD COLUMN customer_reference text;`). In Postgres 16 this is instant metadata-only.\n2. Create a lightweight `BEFORE INSERT OR UPDATE` trigger that mirrors `cust_ref` <-> `customer_reference` so old and new builds stay in sync.\n3. Backfill historical rows in batches of 10,000 using primary-key ranges (`WHERE id BETWEEN $1 AND $2 AND customer_reference IS NULL`) with a 100ms sleep between chunks.\n4. Deploy the app reading and writing `customer_reference`.\n5. Drop the trigger and old column after verifying zero reads in `pg_stat_statements`.',
            ],
          },
        },
      },
      n3: {
        id: 'n3',
        parent: 'n2',
        children: ['n4'],
        message: {
          author: { role: 'user' },
          create_time: 1730909000,
          content: {
            parts: ['Write the backfill SQL loop and index creation safely so we do not trigger autovacuum bloat.'],
          },
        },
      },
      n4: {
        id: 'n4',
        parent: 'n3',
        children: [],
        message: {
          author: { role: 'assistant' },
          create_time: 1730909060,
          content: {
            parts: [
              'Create the index concurrently after the backfill finishes:\n\n```sql\nCREATE INDEX CONCURRENTLY idx_invoices_customer_ref\n  ON invoices (customer_reference)\n  WHERE customer_reference IS NOT NULL;\n```\n\nRun `VACUUM (ANALYZE) invoices;` every 5M rows during the backfill so dead tuples stay bounded and replication lag stays flat.',
            ],
          },
        },
      },
    },
  },
  {
    id: 'conv-japan-02',
    title: '10-day Kyushu train & ryokan itinerary (no car)',
    create_time: 1733500800,
    current_node: 'm2',
    mapping: {
      root: { id: 'root', parent: null, children: ['m1'], message: null },
      m1: {
        id: 'm1',
        parent: 'root',
        children: ['m2'],
        message: {
          author: { role: 'user' },
          create_time: 1733500820,
          content: {
            parts: [
              'Plan a relaxed 10-day Kyushu trip in late November using only JR Kyushu trains and buses. Start in Fukuoka, prioritize hot springs, coffee shops, and coastal walks over big shopping districts.',
            ],
          },
        },
      },
      m2: {
        id: 'm2',
        parent: 'm1',
        children: [],
        message: {
          author: { role: 'assistant' },
          create_time: 1733500890,
          content: {
            parts: [
              'Here is a clean rail-only loop using the 5-day All Kyushu Rail Pass for the middle leg:\n\n- Days 1-2: Fukuoka (Hakata ramen stalls at night, morning ferry to Nokonoshima Island, roasters in Yakuin).\n- Days 3-4: Yufuin via the Yufuin no Mori scenic train. Book one night at a quiet ryokan with a private rotenburo.\n- Days 5-6: Nagasaki (hillside tram loop, Dejima, Glover Garden views at dusk).\n- Days 7-8: Kagoshima via Shinkansen. Take the 15-minute ferry to Sakurajima for the lava trail walk.\n- Days 9-10: Return north to Fukuoka for final food stops and flight out.',
            ],
          },
        },
      },
    },
  },
  {
    id: 'conv-lease-03',
    title: 'Reviewing freelance IP & kill-fee clauses',
    create_time: 1736640000,
    current_node: 'k2',
    mapping: {
      root: { id: 'root', parent: null, children: ['k1'], message: null },
      k1: {
        id: 'k1',
        parent: 'root',
        children: ['k2'],
        message: {
          author: { role: 'user' },
          create_time: 1736640040,
          content: {
            parts: [
              'A client contract says "all pre-existing libraries and tooling used to deliver the work become Client IP upon signing." How should I redline that cleanly without sounding hostile?',
            ],
          },
        },
      },
      k2: {
        id: 'k2',
        parent: 'k1',
        children: [],
        message: {
          author: { role: 'assistant' },
          create_time: 1736640095,
          content: {
            parts: [
              'Carve out Background IP and grant them a perpetual license to use it inside the deliverables, while transferring full ownership of the custom project output only after final payment clears:\n\n"Contractor retains ownership of pre-existing tools, templates, and generic code libraries (Background IP) and grants Client a perpetual, worldwide, royalty-free license to use any Background IP incorporated into the Deliverables. Ownership of custom Deliverables transfers to Client upon receipt of full payment."',
            ],
          },
        },
      },
    },
  },
];

export const STORIES = {
  whatsapp: {
    id: 'whatsapp',
    tabLabel: 'Partner visa & court records',
    person: 'Priya',
    fileName: 'WhatsApp_Chat_Priya_Arjun_2024_2025.zip',
    headline: '18 months of WhatsApp messages, turned into a 6-page visa record.',
    body: 'Priya needed dated messages and travel photos for a UK partner visa. Exporting from WhatsApp gave her an unreadable text file and 600 loose JPEGs. Uploading private messages to a random web converter was out of the question. She dropped the ZIP here, bookmarked four key milestones, and printed a clean PDF with timestamps and a SHA-256 verification hash in under two minutes.',
    ctaLabel: "Open Priya's sample chat",
    rawSnippet: `[14/03/24, 09:12:04] Priya Nair: <attached: 0004-BOARDING-PASS.jpg>
Landed safely in Lisbon. Passport control only took 10 minutes!
[14/03/24, 09:14:22] Arjun Mehta: Huge relief. Grab a cab to the flat in Alfama, I left the spare key with the cafe downstairs.
[19/08/24, 16:03:12] Arjun Mehta: <attached: 0019-LEASE-SIGNED.jpg>
Both signatures are on the counter-signed copy.`,
  },
  mbox: {
    id: 'mbox',
    tabLabel: 'Old Gmail Takeout backup',
    person: 'Sam',
    fileName: 'Sam_Takeout_Work_Archive.mbox',
    headline: '6 years of work emails opened without installing Thunderbird.',
    body: 'Before leaving his job, Sam ran Google Takeout to keep his equity grant, W-2 tax forms, and expense approvals. Google handed him a single giant .mbox file that froze Apple Mail and TextEdit. Here, Folio reads Gmail labels into real folders, lets him search for his strike price instantly, and saves clean PDFs for his accountant.',
    ctaLabel: "Open Sam's sample mailbox",
    rawSnippet: `From 1849201948102@xxx Mon Jan 15 09:42:10 +0000 2024
From: "Hannah Brooks (People Ops)" <hannah@northstar-labs.example>
Subject: Signed Equity Grant Agreement & Vesting Schedule (2024)
X-Gmail-Labels: Inbox,Contracts,Important

Attached is your counter-signed 2024 Option Grant Agreement...`,
  },
  ai: {
    id: 'ai',
    tabLabel: 'Broken ChatGPT JSON export',
    person: 'Maya',
    fileName: 'Maya_ChatGPT_conversations.json',
    headline: 'Two years of AI research rescued from a single-line JSON file.',
    body: 'Maya exported her ChatGPT history before switching tools. OpenAI sent a nested tree of node IDs in conversations.json that crashed her editor and broke older scripts. Folio walks the active conversation branch locally, renders every SQL block cleanly, and exports Obsidian-ready Markdown.',
    ctaLabel: "Open Maya's sample AI export",
    rawSnippet: `[{"id":"conv-postgres-01","title":"Zero-downtime Postgres column rename plan","current_node":"n4","mapping":{"root":{"id":"root","parent":null,"children":["n1"]},"n1":{"parent":"root","message":{"author":{"role":"user"},"content":{"parts":["We have a 90M-row invoices table..."]}}}}}...]`,
  },
  health: {
    id: 'health',
    tabLabel: 'Doctor visit & AI health summary',
    person: 'Elena',
    fileName: 'Apple_Health_Export_Elena.zip',
    headline: '90 days of Apple Health vitals turned into a 2-page doctor summary.',
    body: 'Before a cardiology follow-up, Elena exported her Apple Health data and got a 640 MB XML dump that crashed Excel. She did not want to upload medical records to a cloud site. Folio stream-parsed export.zip offline in her browser, deduplicated Apple Watch and iPhone steps, paired her blood pressure and ECG logs, and exported both a doctor-ready PDF and a clean daily CSV.',
    ctaLabel: "Open Elena's sample health export",
    rawSnippet: `<HealthData locale="en_US">
  <Me HKCharacteristicTypeIdentifierDateOfBirth="1989-07-14" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexFemale" HKCharacteristicTypeIdentifierBloodType="HKBloodTypeOPositive"/>
  <Record type="HKQuantityTypeIdentifierBloodPressureSystolic" sourceName="Omron Cuff" unit="mmHg" startDate="2026-11-12 08:15:00 -0500" value="134"/>
  <Record type="HKQuantityTypeIdentifierBloodPressureDiastolic" sourceName="Omron Cuff" unit="mmHg" startDate="2026-11-12 08:15:00 -0500" value="86"/>
  <Record type="HKQuantityTypeIdentifierRestingHeartRate" sourceName="Elena's Apple Watch" unit="count/min" startDate="2026-11-12 07:05:00 -0500" value="62"/>
</HealthData>`,
  },
};

function buildSampleAppleHealthXml() {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<HealthData locale="en_US">',
    '  <ExportDate value="2026-11-18 09:30:00 -0500"/>',
    '  <Me HKCharacteristicTypeIdentifierDateOfBirth="1989-07-14" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexFemale" HKCharacteristicTypeIdentifierBloodType="HKBloodTypeOPositive"/>',
  ];

  const baseDate = new Date(2026, 7, 1, 12, 0, 0); // Aug 1, 2026 -> 110 days up to Nov 18, 2026
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

  const bpSchedule = [
    { offset: 14, sys: 122, dia: 78, time: '08:10:00' },
    { offset: 36, sys: 124, dia: 79, time: '08:22:00' },
    { offset: 58, sys: 128, dia: 81, time: '08:05:00' },
    { offset: 74, sys: 134, dia: 86, time: '08:15:00' },
    { offset: 86, sys: 126, dia: 80, time: '08:18:00' },
    { offset: 96, sys: 136, dia: 88, time: '20:40:00' },
    { offset: 103, sys: 123, dia: 79, time: '08:12:00' },
    { offset: 108, sys: 121, dia: 77, time: '08:09:00' },
  ];
  const bpByDay = new Map(bpSchedule.map((b) => [b.offset, b]));

  const workoutTypes = [
    { type: 'HKWorkoutActivityTypeRunning', dur: 34, dist: 5.4, kcal: 362 },
    { type: 'HKWorkoutActivityTypeTraditionalStrengthTraining', dur: 45, dist: 0, kcal: 295 },
    { type: 'HKWorkoutActivityTypeCycling', dur: 48, dist: 16.2, kcal: 418 },
    { type: 'HKWorkoutActivityTypeWalking', dur: 38, dist: 3.1, kcal: 174 },
  ];

  for (let i = 0; i < 110; i++) {
    const d = new Date(baseDate.getTime() + i * 86400000);
    const prev = new Date(d.getTime() - 86400000);
    const dayStr = fmtDay(d);
    const prevStr = fmtDay(prev);
    const wave = Math.sin(i * 0.42);
    const rhr = Math.round(62 + wave * 2.5);
    const hrMin = rhr - 6;
    const hrAvg = Math.round(73 + wave * 4);
    const hrMax = Math.round(132 + (i % 4 === 0 ? 28 : 10) + wave * 6);
    const hrv = Math.round(51 - wave * 6);
    const spo2 = (0.978 + (i % 3) * 0.004).toFixed(3);
    const watchSteps = Math.round(8100 + Math.cos(i * 0.55) * 1950 + (i % 7 === 5 ? 2400 : 0));
    const phoneSteps = Math.round(watchSteps * 0.62); // Intentionally duplicated on iPhone to demonstrate deduplication
    const kcal = Math.round(460 + (watchSteps - 6000) * 0.055);
    const sleepMin = Math.round(432 + Math.sin(i * 0.7) * 34); // ~6.6h to 7.8h
    const wakeMin = (23 * 60 + 20 + sleepMin) % (24 * 60);
    const wakeHr = Math.floor(wakeMin / 60);
    const wakeMm = wakeMin % 60;

    lines.push(
      `  <Record type="HKQuantityTypeIdentifierRestingHeartRate" sourceName="Elena's Apple Watch" unit="count/min" startDate="${dayStr} 07:05:00 -0500" endDate="${dayStr} 07:05:00 -0500" value="${rhr}"/>`,
      `  <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Elena's Apple Watch" unit="count/min" startDate="${dayStr} 06:30:00 -0500" endDate="${dayStr} 06:30:00 -0500" value="${hrMin}"/>`,
      `  <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Elena's Apple Watch" unit="count/min" startDate="${dayStr} 12:15:00 -0500" endDate="${dayStr} 12:15:00 -0500" value="${hrAvg}"/>`,
      `  <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Elena's Apple Watch" unit="count/min" startDate="${dayStr} 18:10:00 -0500" endDate="${dayStr} 18:10:00 -0500" value="${hrMax}"/>`,
      `  <Record type="HKQuantityTypeIdentifierHeartRateVariabilitySDNN" sourceName="Elena's Apple Watch" unit="ms" startDate="${dayStr} 07:10:00 -0500" endDate="${dayStr} 07:10:00 -0500" value="${hrv}"/>`,
      `  <Record type="HKQuantityTypeIdentifierOxygenSaturation" sourceName="Elena's Apple Watch" unit="%" startDate="${dayStr} 07:15:00 -0500" endDate="${dayStr} 07:15:00 -0500" value="${spo2}"/>`,
      `  <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Elena's Apple Watch" unit="count" startDate="${dayStr} 08:00:00 -0500" endDate="${dayStr} 21:00:00 -0500" value="${watchSteps}"/>`,
      `  <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Elena's iPhone" unit="count" startDate="${dayStr} 08:00:00 -0500" endDate="${dayStr} 21:00:00 -0500" value="${phoneSteps}"/>`,
      `  <Record type="HKQuantityTypeIdentifierActiveEnergyBurned" sourceName="Elena's Apple Watch" unit="kcal" startDate="${dayStr} 08:00:00 -0500" endDate="${dayStr} 21:00:00 -0500" value="${kcal}"/>`,
      `  <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Elena's Apple Watch" startDate="${prevStr} 23:20:00 -0500" endDate="${dayStr} ${pad2(wakeHr)}:${pad2(wakeMm)}:00 -0500" value="HKCategoryValueSleepAnalysisAsleepCore"/>`
    );

    if (i % 7 === 0 || i === 109) {
      const weight = (64.9 - (i / 109) * 1.3 + wave * 0.15).toFixed(1);
      lines.push(`  <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Withings Scale" unit="kg" startDate="${dayStr} 07:45:00 -0500" endDate="${dayStr} 07:45:00 -0500" value="${weight}"/>`);
    }

    const bp = bpByDay.get(i);
    if (bp) {
      lines.push(
        `  <Record type="HKQuantityTypeIdentifierBloodPressureSystolic" sourceName="Omron Cuff" unit="mmHg" startDate="${dayStr} ${bp.time} -0500" endDate="${dayStr} ${bp.time} -0500" value="${bp.sys}"/>`,
        `  <Record type="HKQuantityTypeIdentifierBloodPressureDiastolic" sourceName="Omron Cuff" unit="mmHg" startDate="${dayStr} ${bp.time} -0500" endDate="${dayStr} ${bp.time} -0500" value="${bp.dia}"/>`
      );
    }

    if (i % 9 === 3) {
      const wt = workoutTypes[(Math.floor(i / 9)) % workoutTypes.length];
      lines.push(
        `  <Workout workoutActivityType="${wt.type}" duration="${wt.dur}" durationUnit="min" totalDistance="${wt.dist}" totalDistanceUnit="km" totalEnergyBurned="${wt.kcal}" totalEnergyBurnedUnit="kcal" sourceName="Elena's Apple Watch" startDate="${dayStr} 17:40:00 -0500" endDate="${dayStr} 18:20:00 -0500"/>`
      );
    }
  }

  lines.push('</HealthData>');
  return lines.join('\n');
}

const SAMPLE_APPLE_HEALTH_ECGS = [
  {
    fileName: 'ecg_2026-10-18.csv',
    csvText: `Name,Elena Torres
Date of Birth,1989-07-14
Recorded Date,2026-10-18 19:24:11 -0500
Classification,Sinus Rhythm
Symptoms,None
Average Heart Rate,65 bpm
Software Version,2.0
Device,"Watch7,5"
Sample Rate,512 Hz`,
  },
  {
    fileName: 'ecg_2026-11-05.csv',
    csvText: `Name,Elena Torres
Date of Birth,1989-07-14
Recorded Date,2026-11-05 20:46:02 -0500
Classification,Sinus Rhythm
Symptoms,Rapid or skipping heartbeat
Average Heart Rate,74 bpm
Software Version,2.0
Device,"Watch7,5"
Sample Rate,512 Hz`,
  },
];

export async function loadSampleDataset(key) {
  if (key === 'whatsapp') {
    const sha256 = await sha256Hex(SAMPLE_WHATSAPP_RAW);
    const dataset = await parseWhatsApp(
      SAMPLE_WHATSAPP_RAW,
      {
        fileName: STORIES.whatsapp.fileName,
        fileSize: 4829140,
        sha256,
        loadedAt: Date.now(),
        isSample: true,
        sampleNote: 'Fictional sample archive showing WhatsApp ZIP parsing with inline photos.',
      },
      new Map(),
      {
        '0004-BOARDING-PASS.jpg': SAMPLE_BOARDING_PASS,
        '0019-LEASE-SIGNED.jpg': SAMPLE_LEASE_DOC,
        '0024-FLAT-KEYS.jpg': SAMPLE_KEYS_PHOTO,
      }
    );
    // Pre-bookmark 3 key visa milestones so the user immediately sees how bookmarks work
    [0, 8, 10].forEach((idx) => {
      if (dataset.items[idx]) dataset.items[idx].bookmarked = true;
    });
    return dataset;
  }

  if (key === 'mbox') {
    const sha256 = await sha256Hex(SAMPLE_MBOX_RAW);
    const dataset = parseMbox(SAMPLE_MBOX_RAW, {
      fileName: STORIES.mbox.fileName,
      fileSize: 184220900,
      sha256,
      loadedAt: Date.now(),
      isSample: true,
      sampleNote: 'Fictional Gmail Takeout .mbox sample preserving X-Gmail-Labels folders.',
    });
    if (dataset.items[0]) dataset.items[0].bookmarked = true;
    if (dataset.items[5]) dataset.items[5].bookmarked = true;
    return dataset;
  }

  if (key === 'health') {
    const xmlStr = buildSampleAppleHealthXml();
    const sha256 = await sha256Hex(xmlStr);
    const dataset = await parseAppleHealthXmlText(
      xmlStr,
      {
        fileName: STORIES.health.fileName,
        fileSize: 671088640, // Realistic 640 MB real-world export.zip scale indicator
        sha256,
        loadedAt: Date.now(),
        isSample: true,
        sampleNote: 'Fictional 110-day Apple Health sample with Watch/iPhone step deduplication, blood pressure, workouts, and ECGs.',
      },
      SAMPLE_APPLE_HEALTH_ECGS
    );
    // Pre-bookmark the two elevated BP readings and symptomatic ECG for doctor review
    dataset.items.forEach((item) => {
      if (item.category === 'bp' && item.metrics?.sys >= 130) item.bookmarked = true;
      if (item.category === 'ecg' && item.metrics?.symptoms && item.metrics.symptoms !== 'None') item.bookmarked = true;
    });
    return dataset;
  }

  const rawJsonStr = JSON.stringify(SAMPLE_CHATGPT_JSON);
  const sha256 = await sha256Hex(rawJsonStr);
  const dataset = parseAiExportJson(SAMPLE_CHATGPT_JSON, {
    fileName: STORIES.ai.fileName,
    fileSize: 12490310,
    sha256,
    loadedAt: Date.now(),
    isSample: true,
    sampleNote: 'Fictional ChatGPT conversations.json sample parsed from OpenAI mapping trees.',
  });
  if (dataset.items[1]) dataset.items[1].bookmarked = true;
  return dataset;
}
