import type { Account, Priority, Ticket } from "../domain.ts"

type Topic = readonly [priority: Priority, subject: string, text: string]
type Business = {
  readonly customers: readonly (readonly [name: string, company: string, domain: string])[]
  readonly topics: readonly Topic[]
  readonly agent: readonly string[]
  readonly customer: readonly string[]
  readonly resolved: readonly string[]
}

const newest = 1042
const minute = 60_000

/** Aster sells reporting and dashboards. */
const aster: Business = {
  customers: [
    ["Olivia Bennett", "Northwind", "northwind"],
    ["Daniel Osei", "Harbor & Pine", "harborpine"],
    ["Priya Raman", "Lumen Health", "lumenhealth"],
    ["Marcus Feld", "Feld Logistics", "feldlogistics"],
    ["Sofia Alvarez", "Casa Verde", "casaverde"],
    ["Tom Whitaker", "Brightline Rail", "brightline"],
    ["Hana Sato", "Kumo Studio", "kumo"],
    ["Elena Petrova", "Orbit Insurance", "orbitinsurance"],
    ["Samuel Okafor", "Greenfield Foods", "greenfield"],
    ["Claire Dubois", "Atelier Nord", "ateliernord"],
    ["Ben Carver", "Summit Outdoor", "summitoutdoor"],
  ],
  topics: [
    [
      "high",
      "Unable to export monthly reports",
      "Hi, I'm trying to export our November report as a PDF, but the download stops at 80% and then shows “Export failed”. I've tried Chrome and Safari. Finance needs it by Friday.",
    ],
    [
      "urgent",
      "Charged twice for the December invoice",
      "Our card was charged $480 twice on December 28, but I can only see one invoice in the billing page. Could you refund the duplicate?",
    ],
    [
      "normal",
      "Dashboard shows yesterday's sales",
      "The sales dashboard still shows yesterday's numbers this morning. The refresh time says 6:00 AM, so I expected overnight orders to be there.",
    ],
    [
      "normal",
      "Add a teammate without giving edit access",
      "I'd like our accountant to see every dashboard but not change anything. Which role should I choose when I invite them?",
    ],
    [
      "urgent",
      "Nobody on our team can sign in with SSO",
      "Since about 9:00 this morning everyone gets “Invalid SAML response” when signing in through Okta. We changed nothing on our side.",
    ],
    [
      "low",
      "Change the week to start on Monday",
      "Our weekly charts start on Sunday, which splits our weekends across two weeks. Can we switch them to Monday?",
    ],
    [
      "normal",
      "Scheduled email arrives an hour late",
      "The daily summary is scheduled for 8:00 but has arrived at 9:00 since the clocks changed. Our workspace is set to London time.",
    ],
    [
      "high",
      "Salesforce sync stopped on Tuesday",
      "No new opportunities have come across from Salesforce since Tuesday afternoon. The connection page still says “Healthy”.",
    ],
    [
      "normal",
      "CSV import rejects dates",
      "The importer flags every row with “Unrecognized date”. Our file uses day/month/year, for example 24/11/2026.",
    ],
    [
      "low",
      "Use our brand colors in charts",
      "Is there a way to save our brand palette so new charts use it by default? We currently set the colors by hand each time.",
    ],
    [
      "normal",
      "Update the VAT number on invoices",
      "Our company was re-registered this month and we have a new VAT number. Can it appear on the December invoice as well?",
    ],
    [
      "high",
      "Revenue total differs from the detail table",
      "The headline revenue figure is $12,400 higher than the sum of the rows below it. Both use the same date range and filters.",
    ],
    [
      "normal",
      "Transfer ownership of a workspace",
      "Our workspace owner leaves at the end of the month. How do we move ownership to me before their account is closed?",
    ],
    [
      "low",
      "Keyboard shortcut for the date picker",
      "I change the date range dozens of times a day. Is there a shortcut that opens the picker without the mouse?",
    ],
    [
      "normal",
      "Shared link asks viewers to log in",
      "I shared a dashboard with a client using a public link, but they are asked to log in. It worked for the previous client.",
    ],
    [
      "urgent",
      "Former employee still has access",
      "We removed a former employee yesterday, but the activity log shows them opening a dashboard this morning. Please help us shut off their access.",
    ],
    [
      "normal",
      "Filter by more than one region",
      "I can only pick a single region in the dashboard filter. I need the Nordics and the Baltics together for a review next week.",
    ],
    [
      "normal",
      "Slack alerts post to the wrong channel",
      "Low-stock alerts go to #general even though I selected #warehouse in the alert settings. I've saved the change twice.",
    ],
    [
      "low",
      "Receipt for our annual plan",
      "Could you send a receipt for the annual plan we paid in October? I need one with our full postal address.",
    ],
    [
      "high",
      "API returns 429 during our nightly job",
      "Our nightly export began to receive 429 responses this week. We send about 40 requests a minute, which should be below the limit.",
    ],
    [
      "normal",
      "Restore a deleted dashboard",
      "I deleted the “Q4 pipeline” dashboard by mistake this morning. Can it be brought back with its filters?",
    ],
    [
      "normal",
      "Currency shows as dollars for our Paris team",
      "Our Paris team sees dollar signs on reports that should be in euros. The amounts are right, only the symbol is wrong.",
    ],
    [
      "low",
      "Hide empty rows in tables",
      "Many products have no sales in a given week, so our tables are mostly zeros. Can we hide those rows?",
    ],
    [
      "normal",
      "Password reset email never arrives",
      "I've asked for a reset link three times and nothing has arrived, not even in spam. Other emails from you come through.",
    ],
    [
      "high",
      "Charts are blank on the office display",
      "The dashboard on our office display loads its title and then stays blank. It worked until we restarted the screen last night.",
    ],
    [
      "normal",
      "Upgrade halfway through the billing month",
      "If we move from Team to Business today, do we pay the full price for this month or only the difference?",
    ],
    [
      "normal",
      "Google Sheets connector skips a tab",
      "Our spreadsheet has four tabs, but only three appear in the connector. The missing one is called “Returns 2026”.",
    ],
    [
      "low",
      "Print a dashboard on one page",
      "When I print the operations dashboard, the last chart falls onto a second page. Is there a fit-to-page setting?",
    ],
    [
      "normal",
      "Annotations disappeared from a chart",
      "The notes we added to the traffic chart are gone since the weekend. They explained two outages, so we would like them back.",
    ],
    [
      "high",
      "Excel export leaves out hidden columns",
      "Our auditors need the hidden cost columns, but the Excel file only includes the visible ones. It included them last quarter.",
    ],
    [
      "normal",
      "Two-factor codes rejected on a new phone",
      "I moved to a new phone and my authenticator codes are no longer accepted. I still have two of my backup codes.",
    ],
    [
      "low",
      "Sort dashboards by last opened",
      "We have more than sixty dashboards now. Sorting them by last opened would save me a lot of scrolling.",
    ],
    [
      "normal",
      "Shopify returns counted as sales",
      "Returned orders are still included in the sales total from Shopify. How do we subtract them?",
    ],
    [
      "normal",
      "Copy a dashboard to another workspace",
      "We manage two brands in separate workspaces and want the same dashboard in both. Do I have to rebuild it?",
    ],
    [
      "high",
      "Forecast disappeared after we added a store",
      "The forecast line vanished from our revenue chart as soon as we connected the new store. Our planning meeting is on Thursday.",
    ],
    [
      "low",
      "Request for a security questionnaire",
      "Our procurement team needs a completed security questionnaire before we renew. Whom should I send it to?",
    ],
    [
      "normal",
      "Mobile app signs me out every day",
      "The iPhone app asks me to sign in again each morning. I have “Keep me signed in” turned on.",
    ],
    [
      "normal",
      "Custom metric divides by zero",
      "Our conversion metric shows an error on days with no visits. I'd like it to show 0% on those days.",
    ],
    [
      "low",
      "Rename a data source",
      "We called our first data source “test” and now everyone sees that name. Can I rename it without breaking the reports?",
    ],
    [
      "normal",
      "Webhook sends the same alert twice",
      "Our endpoint receives every threshold alert twice, a few seconds apart. Both have the same alert ID.",
    ],
    [
      "high",
      "PostgreSQL connection times out",
      "Our database connection has timed out since we moved to a new host. The new host is reachable from our own network.",
    ],
    [
      "normal",
      "Nonprofit discount",
      "We are a registered charity and heard that you offer a nonprofit rate. What do you need from us to apply it?",
    ],
    [
      "low",
      "Longer names in the sidebar",
      "Our dashboard names are cut off in the sidebar and several start with the same words. Can the sidebar be made wider?",
    ],
    [
      "normal",
      "Exported numbers use the wrong separator",
      "The CSV uses a point for decimals, but our spreadsheet expects a comma. Is there a regional setting for exports?",
    ],
    [
      "normal",
      "Reduce the number of seats",
      "Three people left our team and we now pay for unused seats. How do we lower the count before the renewal?",
    ],
    [
      "low",
      "Embed a chart in Notion",
      "I pasted a chart link into Notion and it shows a plain link. Can it display the chart itself?",
    ],
    [
      "normal",
      "Historical data only goes back 90 days",
      "We connected our store last week and only see the last 90 days. We hoped to compare against last winter.",
    ],
    [
      "normal",
      "Cancel a scheduled report",
      "A colleague set up a weekly report before leaving and it still goes to twenty people. How can I stop it?",
    ],
  ],
  agent: [
    "Thanks for the clear description. Could you send me a link to the page where you see this, and roughly when it last worked?",
    "Thanks for getting in touch. I've checked your workspace settings and they look right. Could you send a screenshot so that I can compare it with what I see?",
    "I can see what you mean from your workspace. Can you confirm whether your colleagues see the same thing?",
  ],
  customer: [
    "Yes, my colleagues see the same thing. I've just checked again and nothing has changed.",
    "I've sent the screenshot by email. It last worked as expected on Monday.",
    "Thanks for the quick reply. I tried once more with a different browser and got the same result.",
  ],
  resolved: [
    "This is sorted on our side now. I've checked your workspace and everything looks right, so I'll close this ticket. Reply here if you need anything else.",
    "Glad we could settle this on the call. I'm closing the ticket, and a reply here will still reach me.",
  ],
}

/** Fern sells appointment booking. */
const fern: Business = {
  customers: [
    ["Grace Holloway", "Willow Physio", "willowphysio"],
    ["Rafael Costa", "Costa Barbers", "costabarbers"],
    ["Ingrid Larsen", "Fjord Yoga", "fjordyoga"],
    ["Peter Nowak", "Nowak Dental", "nowakdental"],
    ["Amara Diallo", "Bloom Skincare", "bloomskincare"],
    ["Lucy Tran", "Paper Crane Tutoring", "papercrane"],
    ["George Hartley", "Hartley Opticians", "hartley"],
    ["Mei Lin", "Still Water Spa", "stillwater"],
    ["Joanna Reyes", "Paws & Co", "pawsandco"],
    ["Oscar Lind", "Lind Bike Repair", "lindbikes"],
    ["Nadia Haddad", "Cedar Counselling", "cedar"],
  ],
  topics: [
    [
      "high",
      "Clients can book over my lunch break",
      "I blocked 12:30 to 13:30 every day, but two clients booked at 13:00 this week. The block still shows on my own calendar.",
    ],
    [
      "urgent",
      "Two clients booked the same slot",
      "Two clients both have a confirmed appointment with me at 10:00 tomorrow. Can you tell me who booked first and how this happened?",
    ],
    [
      "normal",
      "Reminder texts show the wrong time",
      "Our text reminders are an hour earlier than the booking. The confirmation emails have the right time.",
    ],
    [
      "normal",
      "Set different hours for school holidays",
      "We open longer during school holidays. Can I set those hours in advance without changing the rest of the year?",
    ],
    [
      "urgent",
      "Card payments fail at checkout",
      "Since this morning clients see “Payment could not be completed” when they pay a deposit. Three of them have called us about it.",
    ],
    [
      "low",
      "Add a photo for each team member",
      "Clients often ask who is who. Can we show a photo beside each name on the booking page?",
    ],
    [
      "normal",
      "Google Calendar shows cancelled bookings",
      "When a client cancels, the appointment stays in my Google Calendar. I have to remove it by hand.",
    ],
    [
      "high",
      "Booking page will not load on iPhones",
      "Several clients say that the booking page stays white on their iPhone. It opens normally on my laptop.",
    ],
    [
      "normal",
      "Charge a fee for late cancellations",
      "We'd like to keep the deposit when someone cancels less than 24 hours before. Is there a setting for that?",
    ],
    [
      "low",
      "Change the color of appointment types",
      "First visits and follow-ups have the same color in my calendar. Can I choose a different one for each?",
    ],
    [
      "normal",
      "Move a client's package to a new expiry date",
      "One of our clients was ill for a month and has four sessions left. How can I extend their package to March?",
    ],
    [
      "high",
      "Imported clients have no phone numbers",
      "We imported 600 clients from our old system and the phone column is empty for all of them. The file does contain the numbers.",
    ],
    [
      "normal",
      "Let a colleague manage only their calendar",
      "I'd like a new colleague to edit their own appointments and nobody else's. Which permission does that?",
    ],
    [
      "low",
      "Shorter link for our booking page",
      "Our booking link is too long to print on a card. Can we pick a shorter one?",
    ],
    [
      "normal",
      "Waiting list did not notify anyone",
      "A Saturday slot opened up and nobody on the waiting list received a message. There were five people on it.",
    ],
    [
      "urgent",
      "Tomorrow's appointments have disappeared",
      "My calendar for tomorrow is empty, but I had nine appointments this afternoon. Clients still have their confirmations.",
    ],
    [
      "normal",
      "Add 15 minutes between appointments",
      "I need time to clean the room between clients. Can a gap be added without making the appointment look longer?",
    ],
    [
      "normal",
      "Client receives every email twice",
      "One client gets two copies of each confirmation. I can find only one profile with their address.",
    ],
    [
      "low",
      "Translate the booking page into Norwegian",
      "Most of our clients speak Norwegian. Can the buttons and messages on the booking page be translated?",
    ],
    [
      "high",
      "Deposits missing from the weekly payout",
      "This week's payout is $215 lower than the deposits we took. The missing amounts are all from Sunday.",
    ],
    [
      "normal",
      "Merge two profiles for one client",
      "A client booked with two email addresses and now has two histories. Can I combine them?",
    ],
    [
      "normal",
      "Require a phone number when booking",
      "People leave the phone field empty and we cannot reach them if we run late. Can it be made mandatory?",
    ],
    [
      "low",
      "Print the day's appointments",
      "Our front desk likes a paper list in the morning. Is there a printable view of one day?",
    ],
    [
      "normal",
      "Gift voucher code is not accepted",
      "A client bought a $60 voucher last week and the code is refused at checkout. The voucher page says it is active.",
    ],
    [
      "high",
      "Staff cannot see the new location",
      "We opened a second location on Monday. It appears for me, but my staff cannot select it.",
    ],
    [
      "normal",
      "Switch from monthly to yearly billing",
      "We'd like to pay yearly from January. Will the days left in this month be taken into account?",
    ],
    [
      "normal",
      "Repeat a booking every two weeks",
      "Many clients come every two weeks and I can only repeat bookings weekly or monthly. Is there another way?",
    ],
    [
      "low",
      "Reorder services on the booking page",
      "Our most popular service is at the bottom of the list. How can I move it to the top?",
    ],
    [
      "normal",
      "Class shows as full with two places left",
      "Tuesday's class has ten places and eight bookings, but clients see it as full. I haven't changed the limit.",
    ],
    [
      "high",
      "Intake forms are not attached to bookings",
      "Clients say that they completed the intake form, but it is missing from their appointment. We need it before the first visit.",
    ],
    [
      "normal",
      "Refund a deposit",
      "I need to refund a $25 deposit after we had to cancel. I can see the payment but no refund button.",
    ],
    [
      "low",
      "Add parking directions to confirmations",
      "Clients often struggle to find our car park. Can I add a short note to the confirmation email?",
    ],
    [
      "normal",
      "Outlook events appear as all-day",
      "Appointments that sync to Outlook take up the entire day. The start and end times are only in the description.",
    ],
    [
      "normal",
      "Limit how far ahead clients can book",
      "Someone booked an appointment for next November. We plan our rota three months ahead, so can we set a limit?",
    ],
    [
      "high",
      "Reminder texts stopped on Friday",
      "No client has received a text reminder since Friday, and we've had four no-shows. Our text balance is not empty.",
    ],
    [
      "low",
      "Send a birthday message",
      "We store our clients' birthdays. Can a greeting go out automatically on the day?",
    ],
    [
      "normal",
      "Client cannot reschedule online",
      "A client says that the “Reschedule” button is missing from their confirmation. Their appointment is five days away.",
    ],
    [
      "normal",
      "Tax is missing from receipts",
      "Our receipts show the total without the tax amount. Several business clients need the two listed separately.",
    ],
    [
      "low",
      "Hide prices on the booking page",
      "Our prices depend on the assessment, so we'd rather not list them. Can they be hidden?",
    ],
    [
      "normal",
      "Remove an old staff profile",
      "A former colleague still appears on our booking page. I'd like to remove them but keep their past appointments.",
    ],
    [
      "high",
      "Video link missing from online sessions",
      "Clients who book an online session get a confirmation without the video link. I now send each link by hand.",
    ],
    [
      "normal",
      "Offer a free first consultation",
      "Can we offer a free first consultation that each client can book only once?",
    ],
    [
      "low",
      "Larger text on the front desk screen",
      "The day view is hard to read from a distance. Can the text be made larger on that screen only?",
    ],
    [
      "normal",
      "Export client list for our newsletter",
      "I'd like to export the clients who agreed to receive news from us. The export includes everyone.",
    ],
    [
      "normal",
      "Block a client from booking",
      "One client has missed six appointments. Can we ask them to call us instead of booking online?",
    ],
    [
      "low",
      "Show the calendar from 7:00",
      "My first appointment is at 7:00, but the calendar opens at 9:00 and I scroll up every time.",
    ],
    [
      "normal",
      "Assign rooms automatically",
      "We have three treatment rooms and assign them by hand. Can a free room be chosen when a client books?",
    ],
    [
      "normal",
      "Pause our account for the winter",
      "We close from January to March. Can we pause our plan and keep our client records?",
    ],
  ],
  agent: [
    "Thanks for writing in. Could you send me the name of the client or appointment where you last saw this, so that I can follow it in our records?",
    "Thanks for the details. I've looked at your booking settings and they seem right. Did anything change in your account around that time?",
    "I understand, and I'm looking into it. Is this the same for everyone on your team, or only for you?",
  ],
  customer: [
    "It's the same for everyone here. We noticed it at the front desk first.",
    "Nothing changed that I know of. I've just emailed you the details of the latest one.",
    "Thanks for looking into it. I checked again a moment ago and it's still the same.",
  ],
  resolved: [
    "This is taken care of now, and I've checked it on your account. I'll close the ticket. Reply here if you need anything else.",
    "Thanks for your patience. Everything is set up the way you asked, so I'm closing this ticket. A reply here will still reach us.",
  ],
}

const agents = ["Maya Chen", "Jon Bell", "Nina Park"] as const

function at<T>(items: readonly T[], index: number): T {
  return items[index % items.length]!
}

function seedTickets(business: Business, now: number): Ticket[] {
  return business.topics.map(([priority, subject, text], index) => {
    const [name, company, domain] = at(business.customers, index)
    const id = newest - index
    const status = index % 5 === 4 ? "closed" : index % 4 === 2 ? "pending" : "open"
    const assignee = status === "open" && index % 3 === 1 ? null : at(agents, index)
    const updated = now - (4 + index * 23 + index * index * 3) * minute
    const reply = { author: assignee ?? "Maya Chen", kind: "reply" } as const
    const customer = { author: name, kind: "customer" } as const
    const answer = { ...reply, text: at(business.agent, index) }
    const conversation = [
      { ...customer, text },
      ...(assignee === null ? [] : [answer]),
      ...(status === "pending" || assignee === null
        ? []
        : [{ ...customer, text: at(business.customer, index) }]),
      ...(status === "closed" ? [{ ...reply, text: at(business.resolved, index) }] : []),
    ]
    return {
      id,
      version: 1,
      subject,
      name,
      email: `${name.toLowerCase().replace(" ", ".")}@${domain}.example`,
      company,
      status,
      priority,
      assignee,
      updated,
      messages: conversation.map((message, position) => ({
        ...message,
        id: `${id}-${position + 1}`,
        at: updated - (conversation.length - 1 - position) * 47 * minute,
      })),
    }
  })
}

export function seed(now: number): Record<Account, Ticket[]> {
  const tickets = { aster: seedTickets(aster, now), fern: seedTickets(fern, now) }
  const [, answer, followUp] = tickets.aster[0]!.messages
  answer!.text =
    "Hi Olivia, sorry about that. The export fails when a report has more than 50 charts, and yours has 62. While we fix it, could you export the Sales and Operations sections separately?"
  followUp!.text =
    "Thanks, Maya. Sales exported fine, but Operations still stops at 80%. Could you send me that section before Friday?"
  return tickets
}
