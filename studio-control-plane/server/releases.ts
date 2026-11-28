import { readFileSync } from "node:fs";
import type { ReleaseInfo } from "../shared/release-types.js";

const packageInfo = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };
// History starts with releases actually verified on the existing Helm service.
// Earlier unversioned iterations are not reconstructed from old planning notes.
export const releaseInfo: ReleaseInfo = {
  product: "Helm",
  version: packageInfo.version,
  releases: [
    {
      version: "0.4.5",
      date: "2026-10-14",
      title: "Ask Helm",
      changes: [
        "Ask questions about projects, work, time and permitted studio records from any workspace page.",
        "Inspect answers as charts, cards, lists or tables, with Jev choosing a useful view.",
        "Review proposed studio changes and confirm them before saving.",
        "Discard answers when records or access change while they are being prepared.",
      ],
    },
    {
      version: "0.4.4",
      date: "2026-10-14",
      title: "Shared Arc controls and task drawers",
      changes: [
        "Use Arc badges and accessible search fields consistently across studio pages.",
        "Open task details in a page-level drawer and mention project teammates in comments.",
        "Manage team profiles with clearer access explanations and compact tables.",
        "Preserve the current production privacy, mobile and integration controls.",
      ],
    },
    {
      version: "0.4.3",
      date: "2026-10-14",
      title: "Arc priority controls",
      changes: [
        "Choose client and prospect priorities with Arc Morph select and signal-bar icons.",
        "Keep the same colored priority labels in Clients and Pipeline.",
      ],
    },
    {
      version: "0.4.2",
      date: "2026-10-14",
      title: "Client priorities and categories",
      changes: [
        "Tag clients and prospects High, Medium or Low / Cold, with colored labels and filters.",
        "Filter Clients and Pipeline by Brand or Agency and industry. Linked opportunities use the client category.",
        "Find missing client and primary contact details while retaining historical relationships.",
      ],
    },
    {
      version: "0.4.1",
      date: "2026-10-14",
      title: "Clearer personal briefings",
      changes: [
        "Use short company lead labels and distinguish missing next steps from recorded actions.",
        "Keep blocked-work summaries concise and prevent duplicate sentence punctuation.",
      ],
    },
    {
      version: "0.4.0",
      date: "2026-10-14",
      title: "Personal overview and connected work",
      changes: [
        "Read personal briefings, the current workday and optional weather from your permitted workspace.",
        "Track government bids separately from commercial opportunities and revenue.",
        "Discuss assignments with comments, review task cards and organize stuck or abandoned work.",
        "Use consistent searchable form controls and clearer project handoffs, rates and revenue forecasts.",
        "Animate the existing helmet mark on hover and while loading, respecting reduced motion.",
        "Preserve Partner-only financial privacy, private mobile caching and unsaved drafts.",
      ],
    },
    {
      version: "0.3.0",
      date: "2026-10-13",
      title: "Helm on your phone",
      changes: [
        "Install Helm on your home screen with public app icons and a generic offline connection screen.",
        "Keep private workspace data out of offline storage and wait for an explicit reload before applying updates.",
        "Opt in to generic review notifications after approved server setup; check current account and project access before delivery.",
        "Encrypt device subscriptions and revoke them on sign-out, access loss or provider expiry.",
        "Clear stale Granola review cache after source access is lost; keep missing meeting dates unknown.",
      ],
    },
    {
      version: "0.2.9",
      date: "2026-10-13",
      title: "Secure production connection setup",
      changes: [
        "Save encrypted production QuickBooks app configuration before separately authorizing a company.",
        "Choose the Toggl workspace or Granola space/folder that Helm may read.",
        "Distinguish verified credentials from completed syncs and reviewable records.",
        "Keep Granola private notes and transcripts out of imported summaries; recheck note access and connection ownership.",
        "Show current password-reset email configuration and private Resend setup requirements.",
      ],
    },
    {
      version: "0.2.8",
      date: "2026-10-13",
      title: "Proposal planning and Arc Work",
      changes: [
        "Scope, plan, resource and cost a proposal before preparing its pricing brief.",
        "Use the official Arc kanban with saved status and person moves, and group or sort the task list.",
        "See active projects and studio tasks together on Work.",
        "Save optional personal contact details and preferences, with private originals and reviewed nonfinancial sharing.",
      ],
    },
    {
      version: "0.2.7",
      date: "2026-10-13",
      title: "Searchable clients and reliable form dates",
      changes: [
        "Search and choose clients by name with keyboard and touch controls.",
        "Type a local date or choose it from the calendar, with clear validation.",
        "Keep filled drafts when dismissing a client list or calendar; confirm before discarding an opportunity.",
      ],
    },
    {
      version: "0.2.6",
      date: "2026-10-13",
      title: "Verified signed engagements",
      changes: [
        "Record executed contracts without starting projects or creating offers, invoices or payments.",
        "Review contract economics and original signature evidence in the Partner-only signed engagements view.",
        "Keep unverified signatures in a separate review queue.",
      ],
    },
    {
      version: "0.2.5",
      date: "2026-10-13",
      title: "Partner-only financial privacy",
      changes: [
        "Keep all financial records, team cost rates and rate cards private to active internal Partners.",
        "Apply the same restrictions to API responses, exports, agent access and financial evidence.",
        "Keep ordinary project planning and time workflows available within existing roles.",
      ],
    },
    {
      version: "0.2.3",
      date: "2026-10-13",
      title: "Current brief refinements",
      changes: [
        "Refine current project briefs while protecting saved commercial baselines.",
        "Keep brief corrections within existing planning permissions and audit history.",
      ],
    },
    {
      version: "0.2.2",
      date: "2026-10-13",
      title: "Source provenance corrections",
      changes: [
        "Correct captured source context and occurrence dates with the original source identity intact.",
        "Keep source corrections permission checked, versioned and audited.",
      ],
    },
    {
      version: "0.2.1",
      date: "2026-10-13",
      title: "Sourced studio records",
      changes: [
        "Keep unknown project and opportunity owners unassigned.",
        "Distinguish an unknown sales stage and historical relationship records from the active pipeline.",
        "Keep multiple contacts and source evidence together in each client record.",
      ],
    },
    {
      version: "0.2.0",
      date: "2026-10-12",
      title: "Finance connections and release history",
      changes: [
        "Review connected QuickBooks and Mercury records without sending changes to either provider.",
        "Sync connected providers at 8 AM, 11 AM, 3 PM and 6 PM Mountain Time.",
        "See the running Helm version in your workspace.",
        "Open the changelog to review recorded releases.",
      ],
    },
    {
      version: "0.1.0",
      date: "2026-10-12",
      title: "Team profiles",
      changes: [
        "Use full team names and supplied portraits across people, projects, work, and calendar views.",
        "Keep portraits inside the signed-in workspace, with initials when a photo is unavailable.",
      ],
    },
  ],
};
