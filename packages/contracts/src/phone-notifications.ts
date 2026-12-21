import { z } from "zod";
import { Timestamp } from "./common";

/**
 * A plain `http(s)://host[:port]` address, stored as its origin. Anything more (a path such as a
 * pasted topic link, a query, a user name or password) is refused rather than dropped silently.
 */
export const HttpAddress = z
  .string()
  .trim()
  .max(300)
  .refine(
    (value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        (url.protocol === "https:" || url.protocol === "http:") &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash &&
        !url.username &&
        !url.password
      );
    },
    { message: "Enter an address like https://ntfy.sh, without a path" },
  )
  .transform((value) => new URL(value).origin);

/** An ntfy topic, with ntfy's own rules. Whoever knows it can read it, so treat it as a password. */
export const NtfyTopic = z
  .string()
  .trim()
  .regex(/^[-_A-Za-z0-9]{1,64}$/, "Use 1 to 64 letters, digits, dashes and underscores");

/**
 * What a phone notification can be about: an approval (a factory spec or changed setup commands
 * included), a question, a pull request ready for review, a failed session.
 */
export const PhoneNotificationEvent = z.enum(["approval", "question", "pr_review", "run_failed"]);
export type PhoneNotificationEvent = z.infer<typeof PhoneNotificationEvent>;

/**
 * Phone notifications through ntfy (§11.1): the server posts to `<server>/<topic>` when an inbox
 * item opens. The optional access token is the secret `ntfy.token`, never part of the settings.
 */
export const PhoneNotificationSettings = z.object({
  enabled: z.boolean().default(false),
  /** The ntfy server: the public one or your own. */
  server: HttpAddress.default("https://ntfy.sh"),
  /** Null until the UI fills in a random one, the first time it's turned on; nothing is sent. */
  topic: NtfyTopic.nullable().default(null),
  /** Where the phone opens CodeDen; set, tapping a notification opens its inbox item there. */
  openUrl: HttpAddress.nullable().default(null),
  events: z
    .object({
      approval: z.boolean().default(true),
      question: z.boolean().default(true),
      pr_review: z.boolean().default(true),
      run_failed: z.boolean().default(true),
    })
    .prefault({}),
});
export type PhoneNotificationSettings = z.infer<typeof PhoneNotificationSettings>;

/**
 * `GET /api/notifications/phone`, and the answer of `POST /api/notifications/phone/test` once the
 * test was tried: the last delivery's failure, null when it went through (or none was made since
 * the server started). `reason` never holds the topic, the token or the server's answer.
 */
export const PhoneNotificationStatus = z.object({
  lastFailure: z.object({ at: Timestamp, reason: z.string() }).nullable(),
});
export type PhoneNotificationStatus = z.infer<typeof PhoneNotificationStatus>;
