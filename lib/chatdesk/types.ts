export const CHATDESK_CHANNEL_TYPES = ["phone", "group", "external"] as const;
export const CHATDESK_WIDGET_MODES = ["selector", "direct"] as const;
export const CHATDESK_POSITIONS = ["right", "left"] as const;
export const CHATDESK_LINK_MODES = ["app", "web", "auto"] as const;

export class ChatDeskValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatDeskValidationError";
  }
}

function text(value: unknown, label: string, max: number, required = false, fallback = ""): string {
  if (value === undefined || value === null || value === "") {
    if (required) throw new ChatDeskValidationError(`${label} is required.`);
    return fallback;
  }
  if (typeof value !== "string") throw new ChatDeskValidationError(`${label} must be text.`);
  const clean = value.trim();
  if (required && !clean) throw new ChatDeskValidationError(`${label} is required.`);
  if (clean.length > max) throw new ChatDeskValidationError(`${label} must be ${max} characters or fewer.`);
  return clean;
}

export function chatdeskId(value: unknown, label = "ID"): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new ChatDeskValidationError(`A valid ${label} is required.`);
  return id;
}

export function safeChannelUrl(value: unknown): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/[\u0000-\u001f\u007f]/.test(raw)) return "";
  try {
    const parsed = new URL(raw, "https://local.invalid/");
    if (!["https:", "http:"].includes(parsed.protocol)) return "";
    return raw;
  } catch {
    return "";
  }
}

export function sanitizeSchedule(value: unknown) {
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
  const input = value && typeof value === "object" ? value as Record<string, any> : {};
  const output: Record<string, any> = {};
  for (const day of days) {
    const raw = input[day] || {};
    const slots = Array.isArray(raw.workHours) ? raw.workHours : [];
    output[day] = {
      isWorkingOnDay: raw.isWorkingOnDay === 0 || raw.isWorkingOnDay === false ? 0 : 1,
      workHours: slots.slice(0, 8).map((slot: any) => ({
        startTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(slot?.startTime || "")) ? String(slot.startTime) : "08:00",
        endTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(slot?.endTime || "")) ? String(slot.endTime) : "17:30",
      })),
    };
    if (!output[day].workHours.length) output[day].workHours = [{ startTime: "08:00", endTime: "17:30" }];
  }
  return output;
}

export function validateAgent(input: any, existingId?: number) {
  const name = text(input.name, "Name", 120, true);
  const channelValue = text(input.channel_value ?? input.channelValue, "Channel value", 500, true);
  const channelType = CHATDESK_CHANNEL_TYPES.includes(input.channel_type) ? input.channel_type : /^https?:\/\//i.test(channelValue) ? "group" : "phone";
  const style = input.style && typeof input.style === "object" ? input.style : {};
  return {
    id: existingId ?? null,
    name,
    role_title: text(input.role_title ?? input.roleTitle, "Role title", 120),
    avatar_url: safeChannelUrl(input.avatar_url ?? input.avatarUrl),
    channel_value: channelValue,
    channel_type: channelType,
    default_message: text(input.default_message ?? input.defaultMessage, "Default message", 2000),
    welcome_text: text(input.welcome_text ?? input.welcomeText, "Welcome text", 2000),
    away_text: text(input.away_text ?? input.awayText, "Away text", 400, false, "I will be back soon."),
    offline_text: text(input.offline_text ?? input.offlineText, "Offline text", 400, false, "Currently unavailable."),
    always_available: input.always_available === 0 || input.always_available === false ? 0 : 1,
    schedule: JSON.stringify(sanitizeSchedule(input.schedule)),
    timezone: text(input.timezone, "Timezone", 80),
    is_active: input.is_active === 0 || input.is_active === false ? 0 : 1,
    sort_order: Number.isInteger(Number(input.sort_order)) ? Number(input.sort_order) : 0,
    show_on_widget: input.show_on_widget === 0 || input.show_on_widget === false ? 0 : 1,
    show_on_product: input.show_on_product === 1 || input.show_on_product === true ? 1 : 0,
    style: JSON.stringify({
      shape: style.shape === "square" ? "square" : "round",
      backgroundColor: /^#[0-9a-fA-F]{6}$/.test(String(style.backgroundColor || "")) ? style.backgroundColor : "#2db742",
      textColor: /^#[0-9a-fA-F]{6}$/.test(String(style.textColor || "")) ? style.textColor : "#ffffff",
      label: text(style.label, "Button label", 120),
      width: Math.min(500, Math.max(120, Number(style.width) || 300)),
      height: Math.min(120, Math.max(40, Number(style.height) || 64)),
    }),
  };
}

export function validateWidgetSettings(input: any) {
  const display = input.display && typeof input.display === "object" ? input.display : {};
  const style = input.style && typeof input.style === "object" ? input.style : {};
  const analytics = input.analytics && typeof input.analytics === "object" ? input.analytics : {};
  const links = input.links && typeof input.links === "object" ? input.links : {};
  return {
    display: {
      mode: display.mode === "hide" ? "hide" : display.mode === "include" ? "include" : display.mode === "exclude" ? "exclude" : "all",
      includePages: Array.isArray(display.includePages) ? display.includePages.map(String).slice(0, 200) : [],
      excludePages: Array.isArray(display.excludePages) ? display.excludePages.map(String).slice(0, 200) : [],
      showOnDesktop: display.showOnDesktop !== 0 && display.showOnDesktop !== false,
      showOnMobile: display.showOnMobile !== 0 && display.showOnMobile !== false,
    },
    style: {
      title: text(style.title, "Title", 120, false, "Start a Conversation"),
      responseText: text(style.responseText, "Response text", 240, false, "The team typically replies in a few minutes."),
      description: text(style.description, "Description", 2000),
      backgroundColor: /^#[0-9a-fA-F]{6}$/.test(String(style.backgroundColor || "")) ? style.backgroundColor : "#2db742",
      textColor: /^#[0-9a-fA-F]{6}$/.test(String(style.textColor || "")) ? style.textColor : "#ffffff",
      position: CHATDESK_POSITIONS.includes(style.position) ? style.position : "right",
      bottomDistance: Math.min(200, Math.max(0, Number(style.bottomDistance) || 30)),
      sideDistance: Math.min(200, Math.max(0, Number(style.sideDistance) || 30)),
      launcherLabel: text(style.launcherLabel, "Launcher label", 80),
      showLauncherLabel: style.showLauncherLabel !== 0 && style.showLauncherLabel !== false,
      widgetMode: CHATDESK_WIDGET_MODES.includes(style.widgetMode) ? style.widgetMode : "selector",
      showConsent: style.showConsent === 1 || style.showConsent === true,
      consentText: text(style.consentText, "Consent text", 400, false, "I agree to start a chat session."),
      showPoweredBy: style.showPoweredBy === 1 || style.showPoweredBy === true,
    },
    analytics: {
      enabledGoogle: !!analytics.enabledGoogle,
      enabledFacebook: !!analytics.enabledFacebook,
      enabledGa4: !!analytics.enabledGa4,
    },
    links: {
      desktopMode: CHATDESK_LINK_MODES.includes(links.desktopMode) ? links.desktopMode : "web",
      mobileMode: CHATDESK_LINK_MODES.includes(links.mobileMode) ? links.mobileMode : "app",
      openInNewTab: links.openInNewTab !== 0 && links.openInNewTab !== false,
    },
  };
}
