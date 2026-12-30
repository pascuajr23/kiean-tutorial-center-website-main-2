# KieAn online service: a roadmap inside Philippine law

*As of Dec 30, 2026 (website v1.1.1). Planning guide, not legal advice. Have a Philippine lawyer and accountant confirm it.*

**The idea:** grow from a booking website into the full online side of a tutorial center (booking, paying, learning, parent updates, several branches, other centers). Each stage opens only after its **legal gate** is cleared.

[ROADMAP.md](../ROADMAP.md) remains the product plan. This adds the order the law imposes on it.

Marks: **[V]** found in a web search on Dec 15 or Dec 30, 2026 (mostly secondary sources; read the linked text) · **[C]** check: general knowledge or not settled by the search.

## Stage 0 · Clear these first (now)

These concern what the site already sells or does.

| # | Issue | Why it matters | Action |
| --- | --- | --- | --- |
| 1 | **Kiddie Care (day, night, walk-in), Nursery, Playgroup** are offered on the site | Early childhood programs for young children need registration and a permit to operate through the city or municipal government (ECCD rules, RA 12199) **[V]**. Some cities also list a DSWD license for day care or tutorial centers **[V, one city list]** | Ask each branch's City/Municipal Social Welfare office and the ECCD Council which permit applies. Hold online booking of any program a branch is not permitted for. **Status Dec 30:** the go-live checklist marks branch permits and ECCD/DSWD registration as confirmed; keep the proof for each branch and program on file, and check it covers a program before adding its class hours. The only teacher accepting bookings has no hours for these three yet |
| 2 | **Business papers per branch** | DTI name, mayor's/business permit for every branch, BIR registration (with branches) **[V]** for permits, **[C]** for per-branch BIR | Keep a permit list with expiry dates; renew every January (**next renewal: January 2027**) |
| 3 | **Open Meet links** (anyone with the link joins without being admitted, v0.1.18) | A forwarded link lets a stranger into a child's lesson. Child protection duties under RA 7610 and RA 11930 **[C]** | Recommended: teacher admits guests, or at least a new link per booking and the teacher joins first |
| 4 | **Recording lessons** | Terms allow recording with the teacher's consent only. RA 4200 generally requires consent of **all** parties to record a private conversation **[C]** | Say: no recording without written consent of the teacher and the parent |
| 5 | **BIR invoices** | Every sale needs a BIR-registered invoice; a booking email is not one **[C]**. Mandatory e-invoicing by Dec 31, 2026 covers e-commerce taxpayers who are small or larger; **micro** taxpayers (gross sales under ₱3 million) are excluded **[V]**. No extension found as of Dec 30 **[V, secondary sources]** | **Due Dec 31, 2026.** Ask the accountant now which size class KieAn is; if it is not micro, ask about the Permit to Issue, which the BIR can take 20 working days to evaluate |
| 6 | **NPC registration** | The site holds children's data, including health and SPED notes (sensitive). Registration is mandatory past certain thresholds, such as sensitive data of 1,000+ people **[C]** | Count records, register the DPO if required, keep a breach plan (72-hour notice) |
| 7 | **Children's privacy** | NPC guidance on child-oriented transparency (Dec 2024) asks for a child privacy impact assessment **[V]**; a newer 2026 children's data advisory was reported **[V, text not read]** | Write the assessment; repeat it before each new feature below |
| 8 | **Retention promise** | The privacy policy says data is deleted or anonymised after about five years; automatic cleanup is not built yet. Since v1.1.1 the daily backups also hold parents' uploaded files for 14 days | Build the cleanup already listed in ROADMAP Phase 7, including backups |

## Stage 1 · Run it cleanly (next 3 months)

**Already built:** admin Bookings screen to reschedule, delete and clear bookings (v1.1.0) · parents and staff told when a booking email fails, and backups that include uploaded files (v1.1.1).

**Build:** mark bookings paid after checking the receipt · expire unpaid holds · retention cleanup · staff accounts with roles and an activity log · permit-expiry reminders.

**Gate**
- Teachers: written contracts, ID and clearance checks (NBI), signed child protection policy **[C]**.
- Decide employee or contractor honestly. Fixed schedules and center control usually point to employee, with SSS, PhilHealth, Pag-IBIG and 13th month pay (Labor Code) **[C]**.
- SPED stays *tutoring*. Do not offer or imply occupational, speech or psychological therapy without the licensed professional (RA 11241, RA 11249, RA 10029) **[C]**.

## Stage 2 · Get paid online (3–6 months)

**Build:** payment gateway with automatic "paid" status · invoices tied to payments · refund tracking · parent accounts (sign in, rebook, upload receipt).

**Gate**
- Use a BSP-registered payment provider; the site never holds money or card numbers **[C]**.
- Online seller duties under the Internet Transactions Act (RA 11967), enforced since June 2025: clear price, seller identity, complaint handling **[V]**.
- DTI **Trustmark**: voluntary; one source says only until Dec 31, 2026, so ask now. Confirm with DTI **[V, unsettled]**.
- Lawyer review of the refund rule "no refund after the first session" against the Consumer Act (RA 7394) **[C]**.
- PWD 20% discount (RA 10754): ask whether it applies to tutorials and SPED. The search did not settle it **[C]**.
- Parent accounts need strong sign-in and a proof that the account holder is the parent or guardian.

## Stage 3 · Learning hub (6–12 months)

**Build:** installable web app · attendance · session notes and homework · progress reports · in-site parent–teacher messages · reminders (email, then SMS).

**Gate**
- New child privacy impact assessment; separate consent for progress records.
- No direct private chat between a teacher and a child; a parent can always see messages.
- SMS: only to parents who opted in, with an opt-out.
- Photos, videos, testimonials: written parental consent, optional, withdrawable.
- Learning materials: only the center's own or licensed ones; do not upload scanned textbooks (IP Code, RA 8293) **[C]**.
- AI help for worksheets or reports: no child's names or health details sent to outside AI services; a teacher checks everything.
- Anti-bullying and safe-conduct rules for group and online spaces.

## Stage 4 · Many branches (12–18 months)

**Build:** branch admins who see only their branch · branch prices and promos · owner reports · teacher hours and pay summaries.

**Gate**
- No new branch or program goes live online until its permits are recorded (the app can enforce this).
- Promos may need a DTI sales promotion permit (raffles, discounts advertised as promotions) **[C]**.
- Data access limited by branch and role.

## Stage 5 · Platform for other centers (18+ months)

**Build:** setup wizard · hosted multi-center service · guides.

**Gate**
- A data processing agreement with every center (you become their processor) **[C]**.
- Separate data per center; each center shows its own business name and permits.
- Its own business registration and terms for selling software; possibly a different tax treatment.
- Listing many centers' services may make you an **e-marketplace** with shared liability under RA 11967 **[V, secondary source]**.

## Do not build

- Investment, profit-sharing or franchise-share offers on the site without SEC registration.
- A wallet, store credit that can be cashed out, or lending.
- Formal school programs (kindergarten, elementary, high school credit) without a DepEd permit.
- Overnight or walk-in child care at a branch without the permit for it.
- Selling data, behavioural ads or tracking on children.
- Public rankings or profiles of learners.

## Every release

- [ ] Does it collect anything new about a child? Update the privacy policy and assessment first.
- [ ] Does it change price, payment or refunds? Update terms and invoices.
- [ ] Is the program permitted at that branch?
- [ ] Can a parent see, correct and delete their data?

## Sources

- [RA 12199, ECCD System Act](https://elibrary.judiciary.gov.ph/thebookshelf/showdocs/2/99023)
- [ECCD Council permit guidelines](https://eccdcouncil.gov.ph/wp-content/uploads/2024/10/GUIDELINES-ON-THE-REGISTRATION-AND-GRANTING-OF-PERMIT-AND-RECOGNITION-TO-PUBLIC-AND-PRIVATE-CDCs-LCs.pdf)
- [Candon City permit list](https://candoncity.gov.ph/wp-content/uploads/2024/09/NGA-List-of-Permit-Clearances-1.pdf)
- [NPC child-oriented transparency guidelines](https://privacy.gov.ph/wp-content/uploads/2024/12/Advisory-2024.12.17-Guidelines-on-Child-Oriented-Transparency-w-SGD.pdf)
- [2026 NPC children's data advisory (report)](https://digitalpolicyalert.org/event/43940-national-privacy-commission-adopted-advisory-on-processing-of-childrens-personal-data)
- [DTI enforcement of RA 11967](https://www.sunstar.com.ph/davao/dti-begins-full-enforcement-of-e-commerce-law-liability-rules-2)
- [DTI Trustmark](https://trustmark.dti.gov.ph/)
- [BIR e-invoicing press release](https://bir-cdn.bir.gov.ph/BIR/pdf/PR101SEP2326.pdf)
- [E-invoicing readiness check, RMC 98-2026 (JuanTax)](https://juan.tax/resources/e-invoicing-readiness-check/)
- [E-invoicing deadline guide (Xero)](https://www.xero.com/ph/guides/bir-e-invoicing-deadline-2026/)
- [RA 10754](https://issuances-library.senate.gov.ph/legislative-issuance/republic-act-no-10754)
- [DTI business registration and permits](https://www.dti.gov.ph/negosyo/business-registration-and-permits)
