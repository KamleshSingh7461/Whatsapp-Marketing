/**
 * Pure state machine, message templates, input parsers, and support-hours evaluator
 * for the FREEDOM GLOBAL SPORTS NETWORK (FGSN) WhatsApp Lead Generation & Support Flow.
 *
 * Zero database or network dependencies so every path can be verified deterministically.
 */

export type BotState =
  | 'IDLE'
  | 'MAIN_MENU'
  | 'BROADCAST_EVENT_TYPE'
  | 'BROADCAST_EVENT_DETAILS'
  | 'BROADCAST_SERVICES'
  | 'BROADCAST_CONTACT'
  | 'COURSE_INTEREST'
  | 'COURSE_ASSISTANCE'
  | 'COURSE_LEAD_CAPTURE'
  | 'GENERAL_ENQUIRY'
  | 'HUMAN_SUPPORT'
  | 'COMPLETED'
  | 'EXPIRED_OFFER';

export type EnquiryCategoryValue = 'BROADCASTING' | 'COURSES' | 'GENERAL';

export interface BotConfigView {
  botEnabled: boolean;
  courseUrl: string;
  masterClassUrl: string;
  broadcastingDept: string;
  coursesDept: string;
  generalDept: string;
  supportTimezone: string;
  supportStartTime: string;
  supportEndTime: string;
  supportWorkingDays: number[]; // 1=Mon ... 6=Sat, 0=Sun
}

export const DEFAULT_BOT_CONFIG: BotConfigView = {
  botEnabled: true,
  courseUrl: '',
  masterClassUrl: '',
  broadcastingDept: 'Broadcasting Team',
  coursesDept: 'FGSN Learn Team',
  generalDept: 'General Support',
  supportTimezone: 'Asia/Kolkata',
  supportStartTime: '10:00',
  supportEndTime: '18:00',
  supportWorkingDays: [1, 2, 3, 4, 5, 6],
};

export interface BotSessionData {
  previousState?: BotState;
  eventType?: string;
  rawEventDetails?: string;
  eventName?: string;
  location?: string;
  eventDate?: string;
  eventDays?: string;
  audienceSize?: string;
  servicesRequired?: string[];
  rawContactDetails?: string;
  customerName?: string;
  organization?: string;
  designation?: string;
  email?: string;
  preferredPhone?: string;
  courseInterest?: string;
  courseAssistance?: string;
  occupation?: string;
  areaOfInterest?: string;
  queryText?: string;
  leadId?: string;
  leadCode?: string;
  handoverNoteCaptured?: boolean;
}

export type OutboundBotMessage =
  | { kind: 'text'; text: string; previewUrl?: boolean }
  | {
      kind: 'buttons';
      bodyText: string;
      headerText?: string;
      footerText?: string;
      buttons: Array<{ id: string; title: string }>;
    }
  | {
      kind: 'list';
      bodyText: string;
      headerText?: string;
      footerText?: string;
      buttonLabel: string;
      sectionTitle: string;
      rows: Array<{ id: string; title: string; description?: string }>;
    };

export interface LeadUpsertInstruction {
  category: EnquiryCategoryValue;
  department: string;
  humanHandover?: boolean;
  outsideSupportHours?: boolean;
  data: Partial<BotSessionData>;
}

export interface BotTransitionResult {
  nextState: BotState;
  nextCategory: EnquiryCategoryValue | null;
  nextData: BotSessionData;
  outboundMessages: OutboundBotMessage[];
  botPaused?: boolean;
  humanHandover?: boolean;
  handoverDepartment?: string | null;
  contactTagsToAdd?: string[];
  contactDisplayName?: string;
  upsertLead?: LeadUpsertInstruction;
  eventLabel: string;
}

export interface InboundExtracted {
  text: string;
  interactiveId?: string;
  interactiveTitle?: string;
}

export const CONVERSATION_EXPIRY_MS = 24 * 60 * 60 * 1000;

export const EVENT_TYPES: Array<{ id: string; title: string }> = [
  { id: 'EVT_CRICKET', title: 'Cricket' },
  { id: 'EVT_FOOTBALL', title: 'Football' },
  { id: 'EVT_BASKETBALL', title: 'Basketball' },
  { id: 'EVT_VOLLEYBALL', title: 'Volleyball' },
  { id: 'EVT_KABADDI', title: 'Kabaddi' },
  { id: 'EVT_BADMINTON', title: 'Badminton' },
  { id: 'EVT_OTHER', title: 'Other sporting events' },
];

export const BROADCAST_SERVICES: Array<{ id: string; title: string; fullTitle: string }> = [
  { id: 'SVC_STREAMING', title: 'Live sports streaming', fullTitle: 'Live sports streaming' },
  { id: 'SVC_MULTICAM', title: 'Multi-camera production', fullTitle: 'Multi-camera production' },
  { id: 'SVC_SCOREBOARD', title: 'Scoreboard & graphics', fullTitle: 'Scoreboard and graphics integration' },
  { id: 'SVC_COMMENTARY', title: 'Commentary & audio', fullTitle: 'Commentary and audio production' },
  { id: 'SVC_COMPLETE', title: 'Complete solution', fullTitle: 'Complete broadcasting solution' },
  { id: 'SVC_OTHER', title: 'Other requirements', fullTitle: 'Other requirements' },
];

export const COURSE_ASSIST_OPTIONS: Array<{ id: string; title: string; description: string }> = [
  { id: 'ASSIST_CHOOSE', title: 'Help me choose course', description: 'Help me choose the right course' },
  { id: 'ASSIST_REG_COURSE', title: 'Register for a course', description: 'I want to register for a course' },
  { id: 'ASSIST_REG_MC', title: 'Register Master Class', description: 'I want to register for a Master Class' },
  { id: 'ASSIST_REGISTERED', title: 'Already registered', description: 'I have already registered' },
  { id: 'ASSIST_HUMAN', title: 'Talk to FGSN Learn', description: 'Talk to the FGSN Learn Team' },
];

export function extractInboundInput(message: any): InboundExtracted {
  const interactiveId =
    message?.interactive?.button_reply?.id ||
    message?.interactive?.list_reply?.id ||
    undefined;
  const interactiveTitle =
    message?.interactive?.button_reply?.title ||
    message?.interactive?.list_reply?.title ||
    undefined;
  const text = String(
    message?.text?.body ||
      interactiveTitle ||
      message?.button?.text ||
      message?.caption ||
      '',
  ).trim();
  return {
    text,
    interactiveId: interactiveId ? String(interactiveId).trim() : undefined,
    interactiveTitle: interactiveTitle ? String(interactiveTitle).trim() : undefined,
  };
}

export function normalizeText(val: string | undefined): string {
  return String(val ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function isWithinSupportHours(config: BotConfigView, now: Date = new Date()): boolean {
  const tz = config.supportTimezone || 'Asia/Kolkata';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);

    const weekdayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const wkStr = parts.find(p => p.type === 'weekday')?.value || 'Mon';
    const dayNum = weekdayMap[wkStr] ?? 1;
    const allowedDays = config.supportWorkingDays?.length ? config.supportWorkingDays : [1, 2, 3, 4, 5, 6];
    if (!allowedDays.includes(dayNum)) return false;

    let hour = Number(parts.find(p => p.type === 'hour')?.value ?? '10');
    if (hour === 24) hour = 0;
    const minute = Number(parts.find(p => p.type === 'minute')?.value ?? '0');
    const nowMinutes = hour * 60 + minute;

    const [startH, startM] = (config.supportStartTime || '10:00').split(':').map(Number);
    const [endH, endM] = (config.supportEndTime || '18:00').split(':').map(Number);
    const startTotal = (startH || 10) * 60 + (startM || 0);
    const endTotal = (endH || 18) * 60 + (endM || 0);

    return nowMinutes >= startTotal && nowMinutes < endTotal;
  } catch {
    return true;
  }
}

export function departmentForCategory(
  category: EnquiryCategoryValue | null | undefined,
  config: BotConfigView,
): string {
  if (category === 'BROADCASTING') return config.broadcastingDept || 'Broadcasting Team';
  if (category === 'COURSES') return config.coursesDept || 'FGSN Learn Team';
  return config.generalDept || 'General Support';
}

const GREETING_WORDS = new Set([
  'hi',
  'hii',
  'hiii',
  'hello',
  'hey',
  'heyy',
  'hola',
  'namaste',
  'good morning',
  'good afternoon',
  'good evening',
  'gm',
  'ga',
  'ge',
  'start',
  'restart',
]);

export function isGreetingOrNoise(text: string): boolean {
  const n = normalizeText(text).replace(/[!.,?]+$/g, '');
  if (!n) return true;
  if (GREETING_WORDS.has(n)) return true;
  if (n === '?' || n === 'ok' || n === 'okay' || n === 'yes' || n === 'no' || n === 'test') return true;
  return false;
}

function isMenuCommand(input: InboundExtracted): boolean {
  if (input.interactiveId === 'CMD_MENU' || input.interactiveId === 'EXP_NEW') return true;
  const n = normalizeText(input.text);
  return ['menu', 'main menu', 'home', '0', 'return to main menu'].includes(n);
}

function isHumanCommand(input: InboundExtracted): boolean {
  if (
    input.interactiveId === 'CMD_HUMAN' ||
    input.interactiveId === 'MENU_HUMAN' ||
    input.interactiveId === 'ASSIST_HUMAN'
  ) {
    return true;
  }
  const n = normalizeText(input.text);
  return [
    'human',
    'agent',
    'support',
    'representative',
    'talk to team',
    'talk to our team',
    'talk to a human',
    'talk to human',
    'customer care',
  ].includes(n);
}

function isBackCommand(input: InboundExtracted): boolean {
  if (input.interactiveId === 'CMD_BACK') return true;
  const n = normalizeText(input.text);
  return ['back', 'previous', 'go back'].includes(n);
}

// ---------------------------------------------------------------------------
// Outbound Message Builders (Exact FGSN Spec)
// ---------------------------------------------------------------------------

export function buildWelcomeMenuMessage(isReturn = false): OutboundBotMessage {
  const bodyText = isReturn
    ? `How else can we assist you?\n\nPlease select an option:\n\n1️⃣ Broadcasting & Media Production\n2️⃣ Media Courses & Master Classes\n3️⃣ General Enquiry\n4️⃣ Talk to Our Team`
    : `Hello! Welcome to FREEDOM GLOBAL SPORTS NETWORK (FGSN).\n\nThank you for reaching out to us.\n\nWe are here to assist you with sports broadcasting, media production, professional media courses and master classes.\n\nPlease select an option below:\n\n1️⃣ Broadcasting & Media Production\n2️⃣ Media Courses & Master Classes\n3️⃣ General Enquiry\n4️⃣ Talk to Our Team`;

  return {
    kind: 'list',
    headerText: isReturn ? 'FGSN Main Menu' : 'FREEDOM GLOBAL SPORTS NETWORK',
    bodyText,
    footerText: 'Reply with an option or type MENU / HUMAN anytime',
    buttonLabel: 'Select Option',
    sectionTitle: 'How can we help?',
    rows: [
      { id: 'MENU_BROADCASTING', title: 'Broadcasting & Prod.', description: 'Live sports broadcasting, event coverage & production' },
      { id: 'MENU_COURSES', title: 'Media Courses & Classes', description: 'Professional courses & live master classes' },
      { id: 'MENU_GENERAL', title: 'General Enquiry', description: 'Any other questions or assistance' },
      { id: 'MENU_HUMAN', title: 'Talk to Our Team', description: 'Connect with a live FGSN representative' },
    ],
  };
}

export function buildBroadcastEventTypeMessage(): OutboundBotMessage {
  return {
    kind: 'list',
    headerText: 'FGSN Broadcasting Services',
    bodyText:
      'Thank you for your interest in FGSN Broadcasting & Media Production Services!\n\nWhat type of sporting event are you looking to broadcast?',
    footerText: 'Type BACK, MENU, or HUMAN anytime',
    buttonLabel: 'Select Event Type',
    sectionTitle: 'Sporting Events',
    rows: EVENT_TYPES.map(e => ({ id: e.id, title: e.title })),
  };
}

export function buildBroadcastEventDetailsMessage(): OutboundBotMessage {
  return {
    kind: 'text',
    text:
      'Great! Please share the following details about your event:\n\n' +
      '• Event or tournament name\n' +
      '• City and event location\n' +
      '• Expected event date\n' +
      '• Number of matches or event days\n' +
      '• Expected audience size (optional)\n\n' +
      '(Please reply with these details in one message. Type BACK to change sport, MENU for main menu, or HUMAN to speak with our team.)',
  };
}

export function buildBroadcastServicesMessage(): OutboundBotMessage {
  return {
    kind: 'list',
    headerText: 'Broadcasting Requirements',
    bodyText:
      'Which broadcasting services are you looking for?\n\n' +
      '1️⃣ Live sports streaming\n' +
      '2️⃣ Multi-camera production\n' +
      '3️⃣ Scoreboard and graphics integration\n' +
      '4️⃣ Commentary and audio production\n' +
      '5️⃣ Complete broadcasting solution\n' +
      '6️⃣ Other requirements\n\n' +
      'Select an option below, or reply with multiple numbers (e.g. "1, 2, 3").',
    footerText: 'Type BACK, MENU, or HUMAN anytime',
    buttonLabel: 'Select Service',
    sectionTitle: 'Production Services',
    rows: BROADCAST_SERVICES.map(s => ({ id: s.id, title: s.title, description: s.fullTitle })),
  };
}

export function buildBroadcastContactMessage(): OutboundBotMessage {
  return {
    kind: 'text',
    text:
      'Please share your contact details so our broadcasting team can connect with you:\n\n' +
      '• Full name\n' +
      '• Organisation / Academy / Tournament name\n' +
      '• Designation (optional)\n' +
      '• Email address\n' +
      '• Preferred contact number\n\n' +
      '(Type BACK to change services, MENU for main menu, or HUMAN to speak with our team.)',
  };
}

export function buildCourseInterestMessage(): OutboundBotMessage {
  return {
    kind: 'buttons',
    headerText: 'FGSN Learn',
    bodyText:
      'Welcome to FGSN Learn!\n\nWe offer professional learning opportunities in sports broadcasting and media production.\n\nWhat are you interested in?\n\n1️⃣ Professional Media Courses\n2️⃣ Live Master Classes\n3️⃣ Both Courses & Master Classes',
    footerText: 'Type MENU or HUMAN anytime',
    buttons: [
      { id: 'COURSE_OPT_COURSES', title: 'Professional Courses' },
      { id: 'COURSE_OPT_MASTERCLASS', title: 'Live Master Classes' },
      { id: 'COURSE_OPT_BOTH', title: 'Both Courses & Class' },
    ],
  };
}

export function buildCourseLinksMessage(config: BotConfigView): OutboundBotMessage {
  const courseLink = config.courseUrl?.trim()
    ? config.courseUrl.trim()
    : 'Link coming soon — our FGSN Learn team will share the official course link shortly.';
  const masterClassLink = config.masterClassUrl?.trim()
    ? config.masterClassUrl.trim()
    : 'Link coming soon — our FGSN Learn team will share the registration link shortly.';

  return {
    kind: 'text',
    previewUrl: Boolean(config.courseUrl?.trim() || config.masterClassUrl?.trim()),
    text:
      'Thank you for your interest in FGSN Learn!\n\n' +
      'Explore our learning opportunities below:\n\n' +
      '🎓 *Professional Media Courses*\n' +
      'Explore our professional courses and learn the skills required to build a career in sports broadcasting and media production.\n' +
      `${courseLink}\n\n` +
      '🎥 *FGSN Learn Master Classes*\n' +
      'Join our expert-led master classes and gain practical insights from industry professionals.\n' +
      `${masterClassLink}\n\n` +
      'You can explore both opportunities and choose the learning experience that suits your interests.',
  };
}

export function buildCourseAssistanceMessage(): OutboundBotMessage {
  return {
    kind: 'list',
    headerText: 'Registration Assistance',
    bodyText: 'Would you like any further assistance?',
    footerText: 'Type BACK, MENU, or HUMAN anytime',
    buttonLabel: 'Select Assistance',
    sectionTitle: 'FGSN Learn Support',
    rows: COURSE_ASSIST_OPTIONS,
  };
}

export function buildCourseLeadCaptureMessage(): OutboundBotMessage {
  return {
    kind: 'text',
    text:
      'Please share your details so our FGSN Learn Team can assist you:\n\n' +
      '• Full name\n' +
      '• Email address\n' +
      '• Current occupation (Student / Working Professional / Other)\n' +
      '• Area of interest\n' +
      '• Course or master class preference\n\n' +
      '(Type BACK to go back, MENU for main menu, or HUMAN to speak with our team.)',
  };
}

export function buildGeneralEnquiryMessage(): OutboundBotMessage {
  return {
    kind: 'text',
    text:
      'Thank you for contacting FREEDOM GLOBAL SPORTS NETWORK.\n\n' +
      'Please briefly describe your query so that our team can assist you.\n\n' +
      'You may also share your name and email address.\n\n' +
      'Our support team will review your enquiry and get back to you.',
  };
}

export function buildCompletedButtonsMessage(bodyText: string, headerText?: string): OutboundBotMessage {
  return {
    kind: 'buttons',
    headerText,
    bodyText,
    buttons: [
      { id: 'CMD_MENU', title: 'Return to Main Menu' },
      { id: 'CMD_HUMAN', title: 'Talk to Our Team' },
    ],
  };
}

export function buildInvalidResponseMessage(): OutboundBotMessage {
  return {
    kind: 'text',
    text:
      "Sorry, we couldn't understand your response.\n\n" +
      'Please select one of the available options or type MENU to return to the main menu.\n\n' +
      'You can also type HUMAN if you would like to speak with our team.',
  };
}

export function buildOutsideHoursMessage(department: string): OutboundBotMessage {
  return {
    kind: 'text',
    text:
      'Thank you for contacting FREEDOM GLOBAL SPORTS NETWORK!\n\n' +
      'Our team is currently outside its support hours.\n\n' +
      'Our working hours are Monday to Saturday, 10:00 AM to 6:00 PM.\n\n' +
      `Your enquiry has been recorded and forwarded to our ${department}, and our team will get back to you during the next working hours.\n\n` +
      'Thank you for your patience!',
  };
}

export function buildHumanSupportMessage(department: string, inHours: boolean): OutboundBotMessage {
  if (!inHours) {
    return buildOutsideHoursMessage(department);
  }
  return {
    kind: 'text',
    text:
      'Certainly! We would be happy to connect you with our team.\n\n' +
      'Please briefly describe how we can assist you.\n\n' +
      'Our support team is available Monday to Saturday, 10:00 AM to 6:00 PM.\n\n' +
      `Your request has been recorded and assigned to our ${department}, and a representative will get back to you as soon as possible.`,
  };
}

// ---------------------------------------------------------------------------
// Field Parsers
// ---------------------------------------------------------------------------

export function parseEventDetails(raw: string): Partial<BotSessionData> {
  const lines = raw
    .split(/\r?\n|;/)
    .map(l => l.replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean);

  const out: Partial<BotSessionData> = { rawEventDetails: raw.trim() };

  const findLabeled = (patterns: RegExp[]) => {
    for (const line of lines) {
      for (const p of patterns) {
        const m = line.match(p);
        if (m && m[1]?.trim()) return m[1].trim();
      }
    }
    return undefined;
  };

  out.eventName = findLabeled([/^(?:event|tournament|match|league)(?:\s+name)?\s*[:\-]\s*(.+)$/i]);
  out.location = findLabeled([/^(?:location|city|venue|place|city\/state)\s*[:\-]\s*(.+)$/i]);
  out.eventDate = findLabeled([/^(?:date|event date|expected date|when)\s*[:\-]\s*(.+)$/i]);
  out.eventDays = findLabeled([/^(?:days|matches|duration|number of matches|number of days)\s*[:\-]\s*(.+)$/i]);
  out.audienceSize = findLabeled([/^(?:audience|expected audience|viewers|crowd)\s*[:\-]\s*(.+)$/i]);

  // Positional fallback if user sent simple lines without labels
  const unlabeled = lines.filter(l => !/^[a-z\s/]{2,30}[:\-]/i.test(l));
  if (!out.eventName && unlabeled[0]) out.eventName = unlabeled[0];
  if (!out.location && unlabeled[1]) out.location = unlabeled[1];
  if (!out.eventDate && unlabeled[2]) out.eventDate = unlabeled[2];
  if (!out.eventDays && unlabeled[3]) out.eventDays = unlabeled[3];
  if (!out.audienceSize && unlabeled[4]) out.audienceSize = unlabeled[4];

  if (!out.eventName && lines.length === 1) {
    out.eventName = lines[0].slice(0, 120);
  }
  return out;
}

export function parseServicesSelection(input: InboundExtracted): string[] | null {
  if (input.interactiveId) {
    const found = BROADCAST_SERVICES.find(s => s.id === input.interactiveId);
    if (found) return [found.fullTitle];
  }
  const norm = normalizeText(input.text);
  if (!norm) return null;

  const picked: string[] = [];
  const add = (val: string) => {
    if (!picked.includes(val)) picked.push(val);
  };

  // Match numbers 1..6 (e.g. "1, 2, 3" or "1 and 3")
  const tokens = norm.split(/[\s,;&+/]+/);
  for (const tok of tokens) {
    if (/^[1-6]$/.test(tok)) {
      const idx = Number(tok) - 1;
      if (BROADCAST_SERVICES[idx]) add(BROADCAST_SERVICES[idx].fullTitle);
    }
  }

  // Match keywords
  if (norm.includes('stream')) add(BROADCAST_SERVICES[0].fullTitle);
  if (norm.includes('multi') || norm.includes('camera')) add(BROADCAST_SERVICES[1].fullTitle);
  if (norm.includes('score') || norm.includes('graphic')) add(BROADCAST_SERVICES[2].fullTitle);
  if (norm.includes('commentary') || norm.includes('audio')) add(BROADCAST_SERVICES[3].fullTitle);
  if (norm.includes('complete') || norm.includes('full') || norm.includes('all')) add(BROADCAST_SERVICES[4].fullTitle);
  if (norm.includes('other')) add(BROADCAST_SERVICES[5].fullTitle);

  return picked.length > 0 ? picked : null;
}

export function parseContactDetails(raw: string, fallbackPhone: string): Partial<BotSessionData> {
  const text = raw.trim();
  const lines = text
    .split(/\r?\n|;/)
    .map(l => l.replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean);

  const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const phoneMatch = text.match(/(?:\+?\d[\d\s\-()]{7,16}\d)/);

  const findLabeled = (patterns: RegExp[]) => {
    for (const line of lines) {
      for (const p of patterns) {
        const m = line.match(p);
        if (m && m[1]?.trim()) return m[1].trim();
      }
    }
    return undefined;
  };

  let customerName = findLabeled([/^(?:full\s+name|name)\s*[:\-]\s*(.+)$/i]);
  const organization = findLabeled([/^(?:org|organisation|organization|academy|tournament|company|club)\s*[:\-]\s*(.+)$/i]);
  const designation = findLabeled([/^(?:designation|role|title|position)\s*[:\-]\s*(.+)$/i]);
  const occupation = findLabeled([/^(?:occupation|profession|status|profile)\s*[:\-]\s*(.+)$/i]);
  const areaOfInterest = findLabeled([/^(?:area\s+of\s+interest|interest|topic)\s*[:\-]\s*(.+)$/i]);

  if (!customerName && lines.length > 0) {
    const candidates = lines.flatMap(l => l.split(',')).map(s => s.trim()).filter(Boolean);
    const firstNonContact = candidates.find(
      l =>
        !l.includes('@') &&
        !/^\+?\d[\d\s\-()]{6,}$/.test(l) &&
        !/^(?:org|organisation|organization|email|phone|mobile|contact|designation|occupation)/i.test(l),
    );
    if (firstNonContact) {
      customerName = firstNonContact.replace(/^(?:name\s*[:\-]\s*)/i, '').trim().slice(0, 80);
    }
  }

  return {
    rawContactDetails: text,
    customerName: customerName || undefined,
    organization: organization || undefined,
    designation: designation || undefined,
    occupation: occupation || undefined,
    areaOfInterest: areaOfInterest || undefined,
    email: emailMatch ? emailMatch[0] : undefined,
    preferredPhone: phoneMatch ? phoneMatch[0].replace(/[^\d+]/g, '') : fallbackPhone,
  };
}

// ---------------------------------------------------------------------------
// State Machine Step Evaluator
// ---------------------------------------------------------------------------

function promptForState(state: BotState, config: BotConfigView): OutboundBotMessage[] {
  switch (state) {
    case 'MAIN_MENU':
    case 'IDLE':
    case 'COMPLETED':
      return [buildWelcomeMenuMessage(false)];
    case 'BROADCAST_EVENT_TYPE':
      return [buildBroadcastEventTypeMessage()];
    case 'BROADCAST_EVENT_DETAILS':
      return [buildBroadcastEventDetailsMessage()];
    case 'BROADCAST_SERVICES':
      return [buildBroadcastServicesMessage()];
    case 'BROADCAST_CONTACT':
      return [buildBroadcastContactMessage()];
    case 'COURSE_INTEREST':
      return [buildCourseInterestMessage()];
    case 'COURSE_ASSISTANCE':
      return [buildCourseAssistanceMessage()];
    case 'COURSE_LEAD_CAPTURE':
      return [buildCourseLeadCaptureMessage()];
    case 'GENERAL_ENQUIRY':
      return [buildGeneralEnquiryMessage()];
    default:
      return [buildWelcomeMenuMessage(true)];
  }
}

function matchMainMenu(input: InboundExtracted): 'BROADCASTING' | 'COURSES' | 'GENERAL' | 'HUMAN' | null {
  if (input.interactiveId === 'MENU_BROADCASTING') return 'BROADCASTING';
  if (input.interactiveId === 'MENU_COURSES') return 'COURSES';
  if (input.interactiveId === 'MENU_GENERAL') return 'GENERAL';
  if (input.interactiveId === 'MENU_HUMAN') return 'HUMAN';

  const n = normalizeText(input.text);
  if (n === '1' || n.includes('broadcast') || n.includes('production') || n.includes('streaming')) return 'BROADCASTING';
  if (n === '2' || n.includes('course') || n.includes('master class') || n.includes('masterclass') || n.includes('learn')) return 'COURSES';
  if (n === '3' || n.includes('general') || n.includes('other query')) return 'GENERAL';
  if (n === '4' || n.includes('human') || n.includes('team') || n.includes('representative') || n.includes('agent')) return 'HUMAN';
  return null;
}

function matchEventType(input: InboundExtracted): string | null {
  if (input.interactiveId) {
    const found = EVENT_TYPES.find(e => e.id === input.interactiveId);
    if (found) return found.title;
  }
  const n = normalizeText(input.text);
  if (/^[1-7]$/.test(n)) {
    return EVENT_TYPES[Number(n) - 1]?.title || null;
  }
  for (const e of EVENT_TYPES) {
    if (n === normalizeText(e.title) || n.includes(normalizeText(e.title.split(' ')[0]))) {
      return e.title;
    }
  }
  return null;
}

function matchCourseInterest(input: InboundExtracted): string | null {
  if (input.interactiveId === 'COURSE_OPT_COURSES') return 'Professional Media Courses';
  if (input.interactiveId === 'COURSE_OPT_MASTERCLASS') return 'Live Master Classes';
  if (input.interactiveId === 'COURSE_OPT_BOTH') return 'Both Courses & Master Classes';

  const n = normalizeText(input.text);
  if (n === '1' || (n.includes('course') && !n.includes('both') && !n.includes('master'))) return 'Professional Media Courses';
  if (n === '2' || (n.includes('master') && !n.includes('both') && !n.includes('professional'))) return 'Live Master Classes';
  if (n === '3' || n.includes('both')) return 'Both Courses & Master Classes';
  return null;
}

function matchCourseAssistance(input: InboundExtracted): string | null {
  if (input.interactiveId) {
    const opt = COURSE_ASSIST_OPTIONS.find(o => o.id === input.interactiveId);
    if (opt) return opt.id;
  }
  const n = normalizeText(input.text);
  if (n === '1' || n.includes('choose')) return 'ASSIST_CHOOSE';
  if (n === '2' || (n.includes('register') && n.includes('course') && !n.includes('already'))) return 'ASSIST_REG_COURSE';
  if (n === '3' || (n.includes('register') && n.includes('master'))) return 'ASSIST_REG_MC';
  if (n === '4' || n.includes('already')) return 'ASSIST_REGISTERED';
  if (n === '5' || n.includes('team') || n.includes('talk') || n.includes('human')) return 'ASSIST_HUMAN';
  return null;
}

export function stepConversation(args: {
  currentState: BotState;
  currentCategory: EnquiryCategoryValue | null;
  currentData: BotSessionData | null | undefined;
  botPaused: boolean;
  lastCustomerMsgAt: Date | null;
  phone: string;
  contactName?: string | null;
  inbound: InboundExtracted;
  config: BotConfigView;
  now?: Date;
}): BotTransitionResult {
  const now = args.now ?? new Date();
  const data: BotSessionData = { ...(args.currentData || {}) };
  const state: BotState = args.currentState || 'IDLE';
  const category: EnquiryCategoryValue | null = args.currentCategory ?? null;

  // If automation is globally disabled or bot is paused for human handover, do NOT send auto-replies.
  // If we're waiting on a handover description, record the message silently onto the lead.
  if (!args.config.botEnabled || args.botPaused) {
    const shouldCaptureNote = args.botPaused && state === 'HUMAN_SUPPORT' && args.inbound.text;
    const dept = departmentForCategory(category, args.config);
    return {
      nextState: state,
      nextCategory: category,
      nextData: shouldCaptureNote
        ? { ...data, queryText: [data.queryText, args.inbound.text].filter(Boolean).join('\n'), handoverNoteCaptured: true }
        : data,
      outboundMessages: [],
      eventLabel: args.botPaused ? 'BOT_PAUSED_SILENT' : 'BOT_DISABLED_SILENT',
      ...(shouldCaptureNote
        ? {
            upsertLead: {
              category: category || 'GENERAL',
              department: dept,
              humanHandover: true,
              data: {
                leadId: data.leadId,
                queryText: [data.queryText, args.inbound.text].filter(Boolean).join('\n'),
              },
            },
          }
        : {}),
    };
  }

  // Long-gap expiry check: if mid-flow and >24 hours since last customer message, offer Resume vs New Enquiry
  const midFlow =
    state !== 'IDLE' &&
    state !== 'MAIN_MENU' &&
    state !== 'COMPLETED' &&
    state !== 'HUMAN_SUPPORT' &&
    state !== 'EXPIRED_OFFER';
  if (
    midFlow &&
    args.lastCustomerMsgAt &&
    now.getTime() - args.lastCustomerMsgAt.getTime() > CONVERSATION_EXPIRY_MS &&
    !isMenuCommand(args.inbound) &&
    !isHumanCommand(args.inbound)
  ) {
    return {
      nextState: 'EXPIRED_OFFER',
      nextCategory: category,
      nextData: { ...data, previousState: state },
      outboundMessages: [
        {
          kind: 'buttons',
          headerText: 'Welcome Back to FGSN!',
          bodyText:
            'Welcome back to FREEDOM GLOBAL SPORTS NETWORK!\n\nIt looks like we had an unfinished enquiry with you. Would you like to continue where you left off or start a new enquiry?',
          buttons: [
            { id: 'EXP_RESUME', title: 'Continue Previous' },
            { id: 'EXP_NEW', title: 'Start New Enquiry' },
            { id: 'CMD_HUMAN', title: 'Talk to Our Team' },
          ],
        },
      ],
      eventLabel: 'SESSION_EXPIRED_OFFER',
    };
  }

  // Handle EXPIRED_OFFER response
  if (state === 'EXPIRED_OFFER') {
    const n = normalizeText(args.inbound.text);
    if (args.inbound.interactiveId === 'EXP_RESUME' || n.includes('continue') || n.includes('resume')) {
      const resumeState = data.previousState && data.previousState !== 'EXPIRED_OFFER' ? data.previousState : 'MAIN_MENU';
      const cleaned = { ...data };
      delete cleaned.previousState;
      return {
        nextState: resumeState,
        nextCategory: category,
        nextData: cleaned,
        outboundMessages: promptForState(resumeState, args.config),
        eventLabel: 'SESSION_RESUMED',
      };
    }
    if (isMenuCommand(args.inbound) || n.includes('new') || n.includes('start')) {
      return {
        nextState: 'MAIN_MENU',
        nextCategory: null,
        nextData: {},
        outboundMessages: [buildWelcomeMenuMessage(true)],
        eventLabel: 'SESSION_RESTARTED',
      };
    }
  }

  // Global HUMAN command at ANY stage (retains enquiry category if one was already picked)
  if (isHumanCommand(args.inbound)) {
    const resolvedCategory: EnquiryCategoryValue = category || 'GENERAL';
    const dept = departmentForCategory(resolvedCategory, args.config);
    const inHours = isWithinSupportHours(args.config, now);
    return {
      nextState: 'HUMAN_SUPPORT',
      nextCategory: resolvedCategory,
      nextData: { ...data, handoverNoteCaptured: false },
      botPaused: true,
      humanHandover: true,
      handoverDepartment: dept,
      contactTagsToAdd: ['Human Support Required', dept],
      outboundMessages: [buildHumanSupportMessage(dept, inHours)],
      upsertLead: {
        category: resolvedCategory,
        department: dept,
        humanHandover: true,
        outsideSupportHours: !inHours,
        data: {
          ...data,
          customerName: data.customerName || args.contactName || undefined,
          queryText: data.queryText || 'Customer requested to talk to FGSN team',
        },
      },
      eventLabel: 'HUMAN_HANDOVER_REQUESTED',
    };
  }

  // Global MENU command at any active stage
  if (isMenuCommand(args.inbound)) {
    return {
      nextState: 'MAIN_MENU',
      nextCategory: null,
      nextData: {},
      botPaused: false,
      humanHandover: false,
      handoverDepartment: null,
      outboundMessages: [buildWelcomeMenuMessage(state !== 'IDLE')],
      eventLabel: 'RETURN_TO_MENU',
    };
  }

  // Global BACK command
  if (isBackCommand(args.inbound)) {
    const backMap: Partial<Record<BotState, BotState>> = {
      BROADCAST_EVENT_TYPE: 'MAIN_MENU',
      BROADCAST_EVENT_DETAILS: 'BROADCAST_EVENT_TYPE',
      BROADCAST_SERVICES: 'BROADCAST_EVENT_DETAILS',
      BROADCAST_CONTACT: 'BROADCAST_SERVICES',
      COURSE_INTEREST: 'MAIN_MENU',
      COURSE_ASSISTANCE: 'COURSE_INTEREST',
      COURSE_LEAD_CAPTURE: 'COURSE_ASSISTANCE',
      GENERAL_ENQUIRY: 'MAIN_MENU',
    };
    const target = backMap[state] || 'MAIN_MENU';
    return {
      nextState: target,
      nextCategory: target === 'MAIN_MENU' ? null : category,
      nextData: target === 'MAIN_MENU' ? {} : data,
      outboundMessages:
        target === 'MAIN_MENU' ? [buildWelcomeMenuMessage(true)] : promptForState(target, args.config),
      eventLabel: `BACK_TO_${target}`,
    };
  }

  // IDLE or COMPLETED -> Any incoming message greets & presents Main Menu (unless they tapped a main menu item directly)
  if (state === 'IDLE' || state === 'COMPLETED') {
    const isFresh = state === 'IDLE';
    return {
      nextState: 'MAIN_MENU',
      nextCategory: null,
      nextData: {},
      botPaused: false,
      humanHandover: false,
      handoverDepartment: null,
      outboundMessages: [buildWelcomeMenuMessage(!isFresh && !!args.lastCustomerMsgAt)],
      eventLabel: isFresh ? 'WELCOME_SENT' : 'NEW_CONVERSATION_MENU',
    };
  }

  // MAIN_MENU selection
  if (state === 'MAIN_MENU') {
    const choice = matchMainMenu(args.inbound);
    if (choice === 'BROADCASTING') {
      return {
        nextState: 'BROADCAST_EVENT_TYPE',
        nextCategory: 'BROADCASTING',
        nextData: {},
        contactTagsToAdd: ['Broadcasting Enquiry'],
        outboundMessages: [buildBroadcastEventTypeMessage()],
        eventLabel: 'MENU_BROADCASTING',
      };
    }
    if (choice === 'COURSES') {
      return {
        nextState: 'COURSE_INTEREST',
        nextCategory: 'COURSES',
        nextData: {},
        contactTagsToAdd: ['FGSN Learn Enquiry'],
        outboundMessages: [buildCourseInterestMessage()],
        eventLabel: 'MENU_COURSES',
      };
    }
    if (choice === 'GENERAL') {
      return {
        nextState: 'GENERAL_ENQUIRY',
        nextCategory: 'GENERAL',
        nextData: {},
        contactTagsToAdd: ['General Enquiry'],
        outboundMessages: [buildGeneralEnquiryMessage()],
        eventLabel: 'MENU_GENERAL',
      };
    }
    if (choice === 'HUMAN') {
      const dept = departmentForCategory(null, args.config);
      const inHours = isWithinSupportHours(args.config, now);
      return {
        nextState: 'HUMAN_SUPPORT',
        nextCategory: 'GENERAL',
        nextData: {},
        botPaused: true,
        humanHandover: true,
        handoverDepartment: dept,
        contactTagsToAdd: ['Human Support Required', dept],
        outboundMessages: [buildHumanSupportMessage(dept, inHours)],
        upsertLead: {
          category: 'GENERAL',
          department: dept,
          humanHandover: true,
          outsideSupportHours: !inHours,
          data: { customerName: args.contactName || undefined, queryText: 'Requested human support from main menu' },
        },
        eventLabel: 'MENU_HUMAN',
      };
    }

    // Invalid option at main menu
    return {
      nextState: 'MAIN_MENU',
      nextCategory: null,
      nextData: data,
      outboundMessages: [buildInvalidResponseMessage(), buildWelcomeMenuMessage(true)],
      eventLabel: 'INVALID_MAIN_MENU',
    };
  }

  // -------------------------------------------------------------------------
  // Flow 1: Broadcasting & Media Production
  // -------------------------------------------------------------------------
  if (state === 'BROADCAST_EVENT_TYPE') {
    const eventType = matchEventType(args.inbound);
    if (!eventType) {
      return {
        nextState: 'BROADCAST_EVENT_TYPE',
        nextCategory: 'BROADCASTING',
        nextData: data,
        outboundMessages: [buildInvalidResponseMessage(), buildBroadcastEventTypeMessage()],
        eventLabel: 'INVALID_EVENT_TYPE',
      };
    }
    return {
      nextState: 'BROADCAST_EVENT_DETAILS',
      nextCategory: 'BROADCASTING',
      nextData: { ...data, eventType },
      contactTagsToAdd: ['Broadcasting Enquiry', eventType],
      outboundMessages: [buildBroadcastEventDetailsMessage()],
      eventLabel: 'BROADCAST_EVENT_SELECTED',
    };
  }

  if (state === 'BROADCAST_EVENT_DETAILS') {
    if (isGreetingOrNoise(args.inbound.text) || args.inbound.text.length < 3) {
      return {
        nextState: 'BROADCAST_EVENT_DETAILS',
        nextCategory: 'BROADCASTING',
        nextData: data,
        outboundMessages: [
          {
            kind: 'text',
            text:
              'Please share your event details (event name, city/location, expected date, and number of matches/days) so we can proceed.\n\nOr type MENU to return to the main menu, or HUMAN to speak with our team.',
          },
        ],
        eventLabel: 'UNRELATED_IN_EVENT_DETAILS',
      };
    }
    const parsed = parseEventDetails(args.inbound.text);
    return {
      nextState: 'BROADCAST_SERVICES',
      nextCategory: 'BROADCASTING',
      nextData: { ...data, ...parsed },
      outboundMessages: [buildBroadcastServicesMessage()],
      eventLabel: 'BROADCAST_DETAILS_CAPTURED',
    };
  }

  if (state === 'BROADCAST_SERVICES') {
    const services = parseServicesSelection(args.inbound);
    if (!services) {
      return {
        nextState: 'BROADCAST_SERVICES',
        nextCategory: 'BROADCASTING',
        nextData: data,
        outboundMessages: [buildInvalidResponseMessage(), buildBroadcastServicesMessage()],
        eventLabel: 'INVALID_BROADCAST_SERVICES',
      };
    }
    return {
      nextState: 'BROADCAST_CONTACT',
      nextCategory: 'BROADCASTING',
      nextData: { ...data, servicesRequired: services },
      outboundMessages: [buildBroadcastContactMessage()],
      eventLabel: 'BROADCAST_SERVICES_CAPTURED',
    };
  }

  if (state === 'BROADCAST_CONTACT') {
    if (isGreetingOrNoise(args.inbound.text) || args.inbound.text.length < 3) {
      return {
        nextState: 'BROADCAST_CONTACT',
        nextCategory: 'BROADCASTING',
        nextData: data,
        outboundMessages: [
          {
            kind: 'text',
            text:
              'Please share your full name, organisation (if applicable), email address, and preferred contact number so our Broadcasting Team can reach out.\n\nOr type MENU for the main menu, or HUMAN to talk to our team.',
          },
        ],
        eventLabel: 'UNRELATED_IN_BROADCAST_CONTACT',
      };
    }
    const contactParsed = parseContactDetails(args.inbound.text, args.phone);
    const merged: BotSessionData = { ...data, ...contactParsed };
    const dept = departmentForCategory('BROADCASTING', args.config);
    const inHours = isWithinSupportHours(args.config, now);

    const confirmText = inHours
      ? 'Thank you for considering FREEDOM GLOBAL SPORTS NETWORK!\n\n' +
        'Your broadcasting enquiry has been successfully received.\n\n' +
        `Our ${dept} will review your requirements and contact you shortly to discuss the next steps.\n\n` +
        'We look forward to working with you!'
      : 'Thank you for considering FREEDOM GLOBAL SPORTS NETWORK!\n\n' +
        'Your broadcasting enquiry has been successfully received.\n\n' +
        `Our ${dept} is currently outside support hours (Monday to Saturday, 10:00 AM to 6:00 PM) and will contact you during the next working hours.\n\n` +
        'We look forward to working with you!';

    return {
      nextState: 'COMPLETED',
      nextCategory: 'BROADCASTING',
      nextData: merged,
      contactTagsToAdd: ['Broadcasting Lead', ...(merged.eventType ? [merged.eventType] : [])],
      contactDisplayName: merged.customerName,
      outboundMessages: [buildCompletedButtonsMessage(confirmText, 'Enquiry Submitted')],
      upsertLead: {
        category: 'BROADCASTING',
        department: dept,
        humanHandover: false,
        outsideSupportHours: !inHours,
        data: merged,
      },
      eventLabel: 'BROADCAST_LEAD_CAPTURED',
    };
  }

  // -------------------------------------------------------------------------
  // Flow 2: Media Courses & Master Classes (FGSN Learn)
  // -------------------------------------------------------------------------
  if (state === 'COURSE_INTEREST') {
    const interest = matchCourseInterest(args.inbound);
    if (!interest) {
      return {
        nextState: 'COURSE_INTEREST',
        nextCategory: 'COURSES',
        nextData: data,
        outboundMessages: [buildInvalidResponseMessage(), buildCourseInterestMessage()],
        eventLabel: 'INVALID_COURSE_INTEREST',
      };
    }

    const updatedData: BotSessionData = { ...data, courseInterest: interest };
    const dept = departmentForCategory('COURSES', args.config);

    // Regardless of which option is selected, share BOTH links immediately, then ask follow-up assistance
    return {
      nextState: 'COURSE_ASSISTANCE',
      nextCategory: 'COURSES',
      nextData: updatedData,
      contactTagsToAdd: ['FGSN Learn Lead', interest],
      outboundMessages: [buildCourseLinksMessage(args.config), buildCourseAssistanceMessage()],
      upsertLead: {
        category: 'COURSES',
        department: dept,
        humanHandover: false,
        outsideSupportHours: !isWithinSupportHours(args.config, now),
        data: {
          ...updatedData,
          customerName: updatedData.customerName || args.contactName || undefined,
        },
      },
      eventLabel: 'COURSE_LINKS_SHARED',
    };
  }

  if (state === 'COURSE_ASSISTANCE') {
    const assistId = matchCourseAssistance(args.inbound);
    if (!assistId) {
      return {
        nextState: 'COURSE_ASSISTANCE',
        nextCategory: 'COURSES',
        nextData: data,
        outboundMessages: [buildInvalidResponseMessage(), buildCourseAssistanceMessage()],
        eventLabel: 'INVALID_COURSE_ASSISTANCE',
      };
    }

    const opt = COURSE_ASSIST_OPTIONS.find(o => o.id === assistId)!;
    const dept = departmentForCategory('COURSES', args.config);
    const inHours = isWithinSupportHours(args.config, now);

    if (assistId === 'ASSIST_HUMAN') {
      return {
        nextState: 'HUMAN_SUPPORT',
        nextCategory: 'COURSES',
        nextData: { ...data, courseAssistance: opt.description, handoverNoteCaptured: false },
        botPaused: true,
        humanHandover: true,
        handoverDepartment: dept,
        contactTagsToAdd: ['Human Support Required', dept],
        outboundMessages: [buildHumanSupportMessage(dept, inHours)],
        upsertLead: {
          category: 'COURSES',
          department: dept,
          humanHandover: true,
          outsideSupportHours: !inHours,
          data: {
            ...data,
            courseAssistance: opt.description,
            customerName: data.customerName || args.contactName || undefined,
          },
        },
        eventLabel: 'COURSE_HUMAN_HANDOVER',
      };
    }

    if (assistId === 'ASSIST_REGISTERED') {
      const doneText =
        'Thank you for your interest in FGSN Learn!\n\n' +
        'Explore our courses and master classes using the links shared above.\n\n' +
        `For any assistance with registration or course details, our ${dept} will be happy to help.`;
      return {
        nextState: 'COMPLETED',
        nextCategory: 'COURSES',
        nextData: { ...data, courseAssistance: opt.description },
        outboundMessages: [buildCompletedButtonsMessage(doneText, 'FGSN Learn')],
        upsertLead: {
          category: 'COURSES',
          department: dept,
          humanHandover: false,
          outsideSupportHours: !inHours,
          data: {
            ...data,
            courseAssistance: opt.description,
            customerName: data.customerName || args.contactName || undefined,
          },
        },
        eventLabel: 'COURSE_ALREADY_REGISTERED',
      };
    }

    // Help choose / register course / register master class -> collect details
    return {
      nextState: 'COURSE_LEAD_CAPTURE',
      nextCategory: 'COURSES',
      nextData: { ...data, courseAssistance: opt.description },
      outboundMessages: [buildCourseLeadCaptureMessage()],
      eventLabel: 'COURSE_CAPTURE_PROMPTED',
    };
  }

  if (state === 'COURSE_LEAD_CAPTURE') {
    if (isGreetingOrNoise(args.inbound.text) || args.inbound.text.length < 3) {
      return {
        nextState: 'COURSE_LEAD_CAPTURE',
        nextCategory: 'COURSES',
        nextData: data,
        outboundMessages: [
          {
            kind: 'text',
            text:
              'Please share your full name, email address, current occupation, and course/master class preference so our FGSN Learn Team can assist you.\n\nOr type MENU for the main menu, or HUMAN to speak with our team.',
          },
        ],
        eventLabel: 'UNRELATED_IN_COURSE_CAPTURE',
      };
    }
    const parsed = parseContactDetails(args.inbound.text, args.phone);
    const merged: BotSessionData = {
      ...data,
      ...parsed,
      areaOfInterest: parsed.areaOfInterest || data.courseInterest || args.inbound.text.slice(0, 120),
    };
    const dept = departmentForCategory('COURSES', args.config);
    const inHours = isWithinSupportHours(args.config, now);
    const confirmText = inHours
      ? 'Thank you for your interest in FGSN Learn!\n\n' +
        `Your enquiry has been received. Our ${dept} will assist you with course information and registration-related queries.\n\n` +
        'We look forward to having you onboard!'
      : 'Thank you for your interest in FGSN Learn!\n\n' +
        `Your enquiry has been received. Our ${dept} is currently outside support hours (Monday to Saturday, 10:00 AM to 6:00 PM) and will assist you during the next working hours.\n\n` +
        'We look forward to having you onboard!';

    return {
      nextState: 'COMPLETED',
      nextCategory: 'COURSES',
      nextData: merged,
      contactTagsToAdd: ['FGSN Learn Lead', 'Course Assistance'],
      contactDisplayName: merged.customerName,
      outboundMessages: [buildCompletedButtonsMessage(confirmText, 'Enquiry Received')],
      upsertLead: {
        category: 'COURSES',
        department: dept,
        humanHandover: false,
        outsideSupportHours: !inHours,
        data: merged,
      },
      eventLabel: 'COURSE_LEAD_CAPTURED',
    };
  }

  // -------------------------------------------------------------------------
  // Flow 3: General Enquiry
  // -------------------------------------------------------------------------
  if (state === 'GENERAL_ENQUIRY') {
    if (isGreetingOrNoise(args.inbound.text) || args.inbound.text.length < 3) {
      return {
        nextState: 'GENERAL_ENQUIRY',
        nextCategory: 'GENERAL',
        nextData: data,
        outboundMessages: [
          {
            kind: 'text',
            text:
              'Please briefly describe your query (and optionally your name and email address) so our team can help you.\n\nOr type MENU for the main menu, or HUMAN to connect directly.',
          },
        ],
        eventLabel: 'UNRELATED_IN_GENERAL',
      };
    }
    const parsed = parseContactDetails(args.inbound.text, args.phone);
    const merged: BotSessionData = {
      ...data,
      ...parsed,
      customerName: parsed.customerName || args.contactName || undefined,
      queryText: args.inbound.text,
    };
    const dept = departmentForCategory('GENERAL', args.config);
    const inHours = isWithinSupportHours(args.config, now);
    const confirmText = inHours
      ? 'Your enquiry has been forwarded to the relevant FGSN team.\n\n' +
        'Our representative will review your request and contact you as soon as possible.\n\n' +
        'Thank you for choosing FREEDOM GLOBAL SPORTS NETWORK!'
      : 'Thank you for contacting FREEDOM GLOBAL SPORTS NETWORK!\n\n' +
        'Our team is currently outside its support hours (Monday to Saturday, 10:00 AM to 6:00 PM).\n\n' +
        'Your enquiry has been recorded, and our team will get back to you during the next working hours.\n\n' +
        'Thank you for your patience!';

    return {
      nextState: 'COMPLETED',
      nextCategory: 'GENERAL',
      nextData: merged,
      contactTagsToAdd: ['General Enquiry', dept],
      contactDisplayName: parsed.customerName,
      outboundMessages: [buildCompletedButtonsMessage(confirmText, 'Enquiry Recorded')],
      upsertLead: {
        category: 'GENERAL',
        department: dept,
        humanHandover: false,
        outsideSupportHours: !inHours,
        data: merged,
      },
      eventLabel: 'GENERAL_LEAD_CAPTURED',
    };
  }

  // Fallback
  return {
    nextState: 'MAIN_MENU',
    nextCategory: null,
    nextData: {},
    outboundMessages: [buildWelcomeMenuMessage(true)],
    eventLabel: 'FALLBACK_MAIN_MENU',
  };
}
